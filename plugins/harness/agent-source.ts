import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAgentMarker, isAgentSource } from '../../packages/contracts/agent-recovery.ts'
import { detachedPath, isDetachedTurn, sourceIdentifier, sourcePath, type DetachedTurn, type VerifiedTurn } from '../../packages/contracts/agent-source.ts'
import { interruptedChat } from '../../packages/contracts/chat-progress.ts'
import { fields, record } from '../../packages/contracts/memory.ts'
import { gateway } from './gateway.ts'

/** 受本工作区私有卷保护的原消息坐标。既不保存文字，也不以模型输出作为身份依据。 */
interface Pointer extends DetachedTurn {
  sessionId: string
  seq: number
  created: number
  cancelled: boolean
}
interface Event { type:string; data:unknown; seq:number; surfaceOp?:string }
interface SourceWindow {
  session: {id:string;origin?:string}
  inheritedEventCount:number
  target:Event
  events:Event[]
}
export interface MessageReader {
  readEvent(input:{sessionId:string;seq:number;after:number},signal:AbortSignal):Promise<SourceWindow>
  traceEvent(input:{sessionId:string;seq:number},signal:AbortSignal):Promise<{replacedBy?:number}>
}
type Owner = (input:unknown)=>{eventId:string;text:string}|undefined

function isPointer(value:unknown):value is Pointer {
  if (!fields(value,['sessionId','eventId','turn','seq','marker','created','cancelled'])) return false
  const {sessionId,eventId,turn,seq,marker,created,cancelled}=value
  return isDetachedTurn({marker,eventId,turn}) && sourceIdentifier(sessionId) && typeof seq==='number'
    && Number.isSafeInteger(seq) && seq>=0 && typeof created==='number' && Number.isSafeInteger(created)
    && created>0 && typeof cancelled==='boolean'
}

export function userCancelled(data:unknown) {
  return record(data) && record(data.reason) && data.reason.kind==='aborted'
    && record(data.reason.reason) && data.reason.reason.kind==='user'
}

/** 宿主工具探针和断流提示都不代表 DeepSeek 的答复已交付。 */
export function finalMessage(data:unknown):boolean {
  if (!record(data) || data.interrupted || !record(data.message) || data.message.role!=='assistant'
    || !Array.isArray(data.message.content)) return false
  if (data.message.content.some(block=>record(block) && block.type==='tool-call')) return false
  const text=data.message.content.filter(block=>record(block) && block.type==='text' && typeof block.text==='string')
    .map(block=>block.text).join('').trim()
  return !!text && !text.endsWith(interruptedChat)
}

// 外部时限由网关掌握，最长 7 天。此处额外保留一天只用于状态核对，不扩大恢复权限。
const maxAge=8*86400000
const maxRecords=4096
export function messageIndex(folder:string, reader:MessageReader, owner:Owner, now=Date.now, send=gateway) {
  const pointers=new Map<string,Pointer>()
  const active=new Set<string>()
  mkdirSync(folder,{mode:0o700,recursive:true})
  const stat=lstatSync(folder)
  if (!stat.isDirectory() || (stat.mode & 0o077)!==0) throw Error('工作区恢复索引权限无效')
  function remove(marker:string) {
    active.delete(marker)
    if (pointers.delete(marker)) unlinkSync(join(folder,marker))
  }
  function sweep() {
    for(const item of pointers.values()) if (item.created+maxAge<=now()) remove(item.marker)
  }
  for (const marker of readdirSync(folder)) {
    if (!isAgentMarker({marker})) continue
    const fd=openSync(join(folder,marker),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      const info=fstatSync(fd)
      if (!info.isFile() || info.size>4096 || info.nlink!==1) throw Error('工作区恢复索引格式无效')
      const data:unknown=JSON.parse(readFileSync(fd,'utf8'))
      if (!isPointer(data) || data.marker!==marker) throw Error('工作区恢复索引损坏')
      pointers.set(marker,data)
    } finally { closeSync(fd) }
  }
  sweep()

  function save(value:Pointer) {
    if (!isPointer(value)) throw Error('原消息坐标无效')
    const tmp=join(folder,'.'+randomUUID())
    writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true})
    renameSync(tmp,join(folder,value.marker))
    pointers.set(value.marker,value)
  }
  function begin(input:DetachedTurn & {sessionId:string;seq:number}) {
    if (pointers.size>=maxRecords) sweep()
    if (pointers.size>=maxRecords || pointers.has(input.marker)) throw Error('工作区恢复索引不可用')
    save({...input,created:now(),cancelled:false})
    active.add(input.marker)
  }

  /** 只在明确取消时发 cancel。仅在助手文本和轮次结束已落盘后发 delivered。 */
  async function finish(marker:string, cancelled:boolean, flushed:()=>Promise<boolean>) {
    const pointer=pointers.get(marker)
    if (!pointer) return
    try {
      if(cancelled) save({...pointer,cancelled:true})
      else if(!await flushed()) return
      const response=await send(cancelled?'/api/v1/agent/cancel':'/api/v1/agent/delivered',{marker})
      if (response.status===404 && !cancelled) return remove(marker)
      const body:unknown=JSON.parse(response.body)
      if(response.status===200 && fields(body,['code','data','message']) && body.code===200 && body.data===null
        && typeof body.message==='string' && body.message.trim()) remove(marker)
    } finally { active.delete(marker) }
  }

  /** 冷启动也通过 Harness 精确读取原始事件，不回放旧消息，不探测其他会话。 */
  async function lookup(pointer:Pointer,signal:AbortSignal) {
    const {seq,sessionId,eventId,turn}=pointer
    if (pointer.cancelled || pointer.created+maxAge<=now()) return
    const window=await reader.readEvent({sessionId,seq,after:50},signal)
    const {session,target,inheritedEventCount}=window
    if (session.id!==sessionId || session.origin==='subagent' || !Number.isSafeInteger(inheritedEventCount)
      || seq<inheritedEventCount || target.seq!==seq || target.type!=='user/message' || target.surfaceOp!=='append'
      || !record(target.data) || !Array.isArray(target.data.content)
      || !target.data.content.every(part=>record(part) && part.type==='text')) return
    const input=owner(target.data)
    if(!input || input.eventId!==eventId || !isAgentSource({...input,sessionId})) return
    let answered=false
    for (const event of window.events) {
      if(event.seq<=seq) continue
      if(event.type==='turn/start') break
      // 同轮内有新的人工输入，之前的指令不能在冷启动时重新生效。
      if(event.type==='user/message' && record(event.data) && record(event.data.source) && event.data.source.kind==='user') return
      if(event.type==='assistant/message') answered=finalMessage(event.data)
      if(event.type==='turn/end') {
        if(userCancelled(event.data)) return
        if(record(event.data) && event.data.turn===turn && record(event.data.reason)
          && event.data.reason.kind==='completed' && answered) return
        break
      }
    }
    const relation=await reader.traceEvent({sessionId,seq},signal)
    if (relation.replacedBy!==undefined || pointer!==pointers.get(pointer.marker)) return
    return {sessionId,...input}
  }
  async function source(marker:string,signal:AbortSignal) {
    const pointer=pointers.get(marker)
    if(!pointer) return {status:404 as const,data:null}
    try {
      const data=await lookup(pointer,signal)
      if(data) return {status:200 as const,data}
    } catch(error) {
      if(!record(error) || !['SESSION_QUERY_EVENT_NOT_FOUND','SESSION_QUERY_SESSION_NOT_FOUND'].includes(String(error.code))) throw error
    }
    return {status:410 as const,data:null}
  }
  async function detached(sessionId:string,signal:AbortSignal) {
    const items:VerifiedTurn[]=[]
    const candidates=Array.from(pointers.values()).filter(item=>
      item.sessionId===sessionId && !item.cancelled && !active.has(item.marker) && item.created+maxAge>now())
    for(const pointer of candidates.sort((a,b)=>b.created-a.created)) {
      signal.throwIfAborted()
      const {marker,turn,eventId}=pointer
      const current=await source(marker,signal)
      if(current.status===200) {
        // 与网关登记的本人原文摘要一致才可展示。摘要仅随本次私有查询传递。
        const inputHash=createHash('sha256').update(JSON.stringify([sessionId,eventId,current.data.text])).digest('hex')
        items.push({marker,turn,eventId,inputHash})
      }
      if(items.length>=20) break
    }
    return items
  }
  return {begin,finish,source,detached,sweep}
}

export function sourceServer(index:ReturnType<typeof messageIndex>, token:string) {
  const expected=Buffer.from('Bearer '+token)
  return createServer({requestTimeout:4000,headersTimeout:3000},(req,res)=>{
    res.setHeader('X-Request-Id',randomUUID())
    res.setHeader('Cache-Control','no-store')
    function reply(status:number,data:unknown=null) {
      const code=status===200 ? 200 : status*100+1
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
        .end(JSON.stringify({code,data,message:status===200?'已核对':'无法核实原消息'}))
    }
    void (async()=>{
      const presented=Buffer.from(req.headers.authorization??'')
      if(presented.length!==expected.length || !timingSafeEqual(presented,expected)) return reply(403)
      if(req.method!=='POST' || ![sourcePath,detachedPath].includes(req.url??'')) return reply(404)
      if(req.headers['content-type']?.split(';')[0]!=='application/json') return reply(400)
      const parts:Buffer[]=[]
      let size=0
      for await(const chunk of req.iterator({destroyOnReturn:false})) {
        if(!Buffer.isBuffer(chunk) || (size+=chunk.length)>2048) return reply(400)
        parts.push(chunk)
      }
      let body:unknown
      try { body=JSON.parse(Buffer.concat(parts).toString('utf8')) }
      catch { return reply(400) }
      const signal=AbortSignal.timeout(2200)
      if(req.url===sourcePath && isAgentMarker(body)) {
        const found=await index.source(body.marker,signal)
        return reply(found.status,found.data)
      }
      if(req.url===detachedPath && fields(body,['sessionId']) && sourceIdentifier(body.sessionId)) {
        return reply(200,await index.detached(body.sessionId,signal))
      }
      reply(400)
    })().catch(()=>reply(503))
  })
}

export function startSourceBridge(reader:MessageReader,owner:Owner) {
  const index=messageIndex('/home/node/.dsh/enterprise-recovery',reader,owner)
  const path='/run/relay/agent.sock'
  const token=readFileSync('/run/secrets/memory_token','utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('无效工作区凭据')
  if(lstatSync(path,{throwIfNoEntry:false})?.isSocket()) unlinkSync(path)
  const server=sourceServer(index,token)
  server.listen(path)
  const timer=setInterval(()=>index.sweep(),3600000).unref()
  return {...index,close:()=>{clearInterval(timer);server.close()}}
}
