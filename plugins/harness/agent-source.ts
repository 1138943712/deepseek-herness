import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAgentMarker, isAgentSource, isRecoveryData, RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'
import { detachedPath, isDetachedTurn, sourceIdentifier, sourcePath, type DetachedTurn, type VerifiedTurn } from '../../packages/contracts/agent-source.ts'
import { interruptedChat } from '../../packages/contracts/chat-progress.ts'
import { pausedChat } from '../../packages/contracts/run-control.ts'
import { fields, record } from '../../packages/contracts/memory.ts'
import { gateway } from './gateway.ts'
import { openHistory, sourceHash, type History, type HistoryKey, type StorageDomain } from './agent-history.ts'

/** 受本工作区私有卷保护的原消息坐标。既不保存文字，也不以模型输出作为身份依据。 */
interface Pointer extends DetachedTurn {
  sessionId: string
  seq: number
  created: number
  cancelled: boolean
  delivered?: true
}
interface Event { type:string; data:unknown; seq:number; surfaceOp?:string; sourceEventSeqs?:readonly number[] }
interface SourceLog {
  session: {id:string;origin?:string}
  inheritedEventCount:number
  events:readonly Event[]
}
interface SourceWindow extends SourceLog { target:Event; events:Event[] }
interface SessionLog {
  header:SourceLog['session']
  inheritedEventCount:number
  readEvents():Promise<readonly Event[]>
}
export interface SessionAccess {
  sessions:{get(id:string):(SessionLog & {id:string})|undefined;flush(session:{id:string;header:{origin?:string}}):Promise<boolean>}
  sessionData:{open(id:string,options:{mode:'read';signal:AbortSignal}):Promise<SessionLog>}
}
export function workspaceReader(reader:MessageReader,access:SessionAccess):MessageReader {
  return {
    readEvent:(input,signal)=>reader.readEvent(input,signal),
    traceEvent:(input,signal)=>reader.traceEvent(input,signal),
    async readLog(sessionId,signal) {
      const log=access.sessions.get(sessionId)??await access.sessionData.open(sessionId,{mode:'read',signal})
      const events=await log.readEvents()
      signal.throwIfAborted()
      return {session:log.header,inheritedEventCount:log.inheritedEventCount,events}
    },
    async durable(sessionId) {
      const live=access.sessions.get(sessionId)
      return !live || access.sessions.flush(live)
    },
  }
}
export interface MessageReader {
  readLog?(sessionId:string,signal:AbortSignal):Promise<SourceLog>
  durable?(sessionId:string):Promise<boolean>
  readEvent(input:{sessionId:string;seq:number;after:number},signal:AbortSignal):Promise<SourceWindow>
  traceEvent(input:{sessionId:string;seq:number},signal:AbortSignal):Promise<{replacedBy?:number}>
}
type Owner = (input:unknown)=>{eventId:string;text:string}|undefined

function isPointer(value:unknown):value is Pointer {
  const keys=['sessionId','eventId','turn','seq','marker','created','cancelled']
  if (!fields(value,keys) && !(fields(value,[...keys,'delivered']) && value.delivered===true && value.cancelled===false)) return false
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
  return !!text && !text.endsWith(interruptedChat) && !text.endsWith(pausedChat)
}

// 外部时限由网关掌握，最长 7 天。此处额外保留一天只用于状态核对，不扩大恢复权限。
const maxAge=8*86400000
const maxRecords=4096
export function messageIndex(folder:string, reader:MessageReader, owner:Owner, now=Date.now, send=gateway, history?:History) {
  const pointers=new Map<string,Pointer>()
  const active=new Set<string>()
  const deferred=new Map<string,number>()
  const pending=new Map<string,Promise<void>>()
  mkdirSync(folder,{mode:0o700,recursive:true})
  const stat=lstatSync(folder)
  if (!stat.isDirectory() || (stat.mode & 0o077)!==0) throw Error('工作区恢复索引权限无效')
  function remove(marker:string) {
    active.delete(marker)
    deferred.delete(marker)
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

  /** 先落本地状态，再投递幂等确认。取消早于 /turn 登记时，404 不能被当作成功。 */
  async function notify(pointer:Pointer) {
    const {marker,cancelled}=pointer
    const response=await send(cancelled?'/api/v1/agent/cancel':'/api/v1/agent/delivered',{marker})
    if (pointer!==pointers.get(marker)) return
    if (response.status===404) {
      if(!cancelled || pointer.created+120000<now()) remove(marker)
      return
    }
    const body:unknown=JSON.parse(response.body)
    if(response.status===200 && fields(body,['code','data','message']) && body.code===200 && body.data===null
      && typeof body.message==='string' && body.message.trim()) remove(marker)
  }

  async function finish(marker:string, cancelled:boolean, flushed:()=>Promise<boolean>) {
    const pointer=pointers.get(marker)
    if (!pointer) return
    try {
      if (!cancelled && (pointer.cancelled || !await flushed() || pointers.get(marker)!==pointer)) return
      const next:Pointer=cancelled ? {...pointer,cancelled:true} : {...pointer,delivered:true}
      if(cancelled) delete next.delivered
      save(next)
      deferred.delete(marker)
      await notify(next)
    } finally { active.delete(marker) }
  }

  function original(event:Event|undefined,id:string,sessionId:string) {
    if(!event || event.type!=='user/message' || event.surfaceOp!=='append' || event.sourceEventSeqs!==undefined
      || !record(event.data) || !Array.isArray(event.data.content)
      || !event.data.content.every(part=>record(part) && part.type==='text')) return
    const input=owner(event.data)
    if(input && input.eventId===id && isAgentSource({...input,sessionId})) return {sessionId,...input}
  }

  function terminal(events:readonly Event[],seq:number,turn?:number) {
    let answered=false
    for(const event of events) {
      if(event.seq<=seq) continue
      if(event.type==='turn/start') break
      if(event.type==='user/message' && record(event.data) && record(event.data.source) && event.data.source.kind==='user') return 'cancelled'
      if(event.type==='assistant/message') answered=finalMessage(event.data)
      if(event.type==='turn/end') {
        if(userCancelled(event.data)) return 'cancelled'
        if(record(event.data) && (turn===undefined || event.data.turn===turn) && record(event.data.reason)
          && event.data.reason.kind==='completed' && answered) return 'answered'
        break
      }
    }
  }

  /** 按原会话坐标查找，不信任外来正文。长轮次或更早上下文按宿主完整日志检查。 */
  async function lookup(pointer:Pointer|HistoryKey,signal:AbortSignal,prior?:string,
    ended?:(state:'cancelled'|'answered')=>void,all=reader.readLog) {
    const {seq,sessionId,eventId,turn}=pointer
    if ('created' in pointer && (pointer.cancelled || pointer.delivered || pointer.created+maxAge<=now())) return
    const window=await reader.readEvent({sessionId,seq,after:50},signal)
    const {session,target,inheritedEventCount}=window
    if(session.id!==sessionId || session.origin==='subagent' || !Number.isSafeInteger(inheritedEventCount)
      || seq<inheritedEventCount || target.seq!==seq) return
    let input=original(target,eventId,sessionId)
    if(!input) return
    let events:readonly Event[]=window.events
    if(prior || events.length>=51 || 'inputHash' in pointer && all) {
      if(!all) return
      const log=await all(sessionId,signal)
      if(log.session.id!==sessionId || log.session.origin==='subagent' || log.inheritedEventCount!==inheritedEventCount
        || original(log.events[seq],eventId,sessionId)?.text!==input.text) return
      events=log.events
      const start=events.findLast(event=>event.seq<seq && event.type==='turn/start')
      if(!start || !record(start.data) || start.data.turn!==turn) return
    }
    if((await reader.traceEvent({sessionId,seq},signal)).replacedBy!==undefined) return
    const state=terminal(events,seq,turn)
    if(state) { ended?.(state);return }
    if(prior) {
      if(prior===eventId) return
      const earlier=events.filter(e=>e.seq>=inheritedEventCount && e.seq<seq && original(e,prior,sessionId))
      if(earlier.length!==1 || terminal(events,earlier[0].seq)==='cancelled') return
      input=original(earlier[0],prior,sessionId)
      if((await reader.traceEvent({sessionId,seq:earlier[0].seq},signal)).replacedBy!==undefined) return
    }
    signal.throwIfAborted()
    if('created' in pointer && pointer!==pointers.get(pointer.marker)) return
    return input
  }
  async function source(marker:string,signal:AbortSignal,prior?:string) {
    const pointer=pointers.get(marker)
    if(!pointer) return {status:404 as const,data:null}
    try {
      const data=await lookup(pointer,signal,prior)
      if(data) return {status:200 as const,data}
    } catch(error) {
      if(!record(error) || !['SESSION_QUERY_EVENT_NOT_FOUND','SESSION_QUERY_SESSION_NOT_FOUND'].includes(String(error.code))) throw error
    }
    return {status:410 as const,data:null}
  }
  function coordinates(pointer:Pointer,text:string):HistoryKey {
    const {marker,turn,eventId,seq,sessionId}=pointer
    return {marker,turn,eventId,seq,sessionId,inputHash:sourceHash(sessionId,eventId,text)}
  }

  /** 完全独立于浏览器的交付循环。这里没有 /chat 或模型重放能力。 */
  async function deliver(pointer:Pointer) {
    const {marker,sessionId,eventId}=pointer
    if(pointer.cancelled || pointer.delivered) return notify(pointer)
    if(!history) return
    const signal=AbortSignal.timeout(8000)
    let state:'cancelled'|'answered'|undefined
    const input=await lookup(pointer,signal,undefined,value=>state=value)
    if(pointer!==pointers.get(marker) || active.has(marker)) return
    if(!input) {
      if(state==='cancelled') return finish(marker,true,async()=>false)
      if(state==='answered' && reader.durable) return finish(marker,false,()=>reader.durable!(sessionId))
      deferred.set(marker,now()+60000)
      return
    }
    const key=coordinates(pointer,input.text)
    // 历史可能在上次写入后、确认交付前断电。再次只读核对，沿用同一份已保存结果。
    const response=await send('/api/v1/agent/recover',{marker,sessionId,eventId,inputHash:key.inputHash},signal)
    if(pointer!==pointers.get(marker)) return
    if(response.status===404) {
      if(pointer.created+120000<now()) remove(marker)
      return
    }
    if(response.status!==200) return
    const body:unknown=JSON.parse(response.body)
    if(!fields(body,['code','data','message']) || body.code!==200 || typeof body.message!=='string' ||
      !body.message.trim() || !isRecoveryData(body.data)) return
    if(body.data.statusCode===RecoveryStatus.Stopped) {
      if(history.read(key)) await history.forget(key)
      deferred.set(marker,now()+3600000)
      return
    }
    if(body.data.statusCode!==RecoveryStatus.Completed) return
    const current=await lookup(key,signal)
    if(!current || current.text!==input.text || active.has(marker) || pointer!==pointers.get(marker)) return
    await history.put(key,body.data)
    // 领域存储可能排队。持久写入返回时再次验证来源，避免把并发编辑或取消确认成交付。
    const latest=await lookup(key,signal)
    if(!latest || latest.text!==input.text || pointer!==pointers.get(marker)) {
      await history.forget(key)
      return
    }
    await finish(marker,false,async()=>true)
  }
  async function tick() {
    const queue=Array.from(pointers.values()).filter(p=>!active.has(p.marker) && !pending.has(p.marker)
      && (deferred.get(p.marker)??0)<=now()).sort((a,b)=>Number(b.cancelled)-Number(a.cancelled)
        || (deferred.get(a.marker)??0)-(deferred.get(b.marker)??0))
    await Promise.all(queue.slice(0,Math.max(0,6-pending.size)).map(pointer=>{
      const {marker}=pointer
      deferred.set(marker,now()+1000)
      const work=deliver(pointer).catch(()=>{
        if(pointers.get(marker)===pointer) deferred.set(marker,now()+3000)
      }).finally(()=>pending.delete(marker))
      pending.set(marker,work)
      return work
    }))
  }
  async function detached(sessionId:string,signal:AbortSignal,before=Number.MAX_SAFE_INTEGER) {
    const items:VerifiedTurn[]=[]
    const candidates=new Map<string,Pointer|HistoryKey>()
    for(const item of history?.entries(sessionId)??[]) if(item.turn<before) candidates.set(item.marker,item)
    for(const item of pointers.values()) {
      if(item.sessionId!==sessionId || item.turn>=before) continue
      if(item.cancelled || active.has(item.marker)) candidates.delete(item.marker)
      else if(!item.delivered && !candidates.has(item.marker)) candidates.set(item.marker,item)
    }
    // 同一页共享一个原始日志快照，替换链仍逐条按宿主当前状态复核。
    let log:Promise<SourceLog>|undefined
    const all=reader.readLog ? ()=>log??=reader.readLog!(sessionId,signal) : undefined
    for(const entry of Array.from(candidates.values()).sort((a,b)=>b.turn-a.turn)){
      signal.throwIfAborted()
      const {marker,turn,eventId}=entry
      let input
      try {input=await lookup(entry,signal,undefined,undefined,all)}
      catch(error) {
        if(record(error) && ['SESSION_QUERY_EVENT_NOT_FOUND','SESSION_QUERY_SESSION_NOT_FOUND'].includes(String(error.code))) continue
        throw error
      }
      if(!input) continue
      const inputHash=sourceHash(sessionId,eventId,input.text)
      if('inputHash' in entry && inputHash!==entry.inputHash) continue
      const saved='inputHash' in entry ? history?.read(entry) : undefined
      items.push({marker,turn,eventId,inputHash,...(saved?{saved}:{})})
      if(items.length>=20) break
    }
    return items
  }
  return {begin,finish,source,detached,sweep,tick,drain:()=>Promise.all(pending.values())}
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
      if(req.url===sourcePath && fields(body,['marker','priorEventId']) && isAgentMarker({marker:body.marker}) && sourceIdentifier(body.priorEventId)) {
        const found=await index.source(String(body.marker),signal,body.priorEventId)
        return reply(found.status,found.data)
      }
      if(req.url===detachedPath && (fields(body,['sessionId']) || fields(body,['sessionId','before']) &&
        typeof body.before==='number' && Number.isSafeInteger(body.before) && body.before>0) && sourceIdentifier(body.sessionId)) {
        return reply(200,await index.detached(body.sessionId,signal,typeof body.before==='number'?body.before:undefined))
      }
      reply(400)
    })().catch(()=>reply(503))
  })
}

export async function startSourceBridge(reader:MessageReader,owner:Owner,storage:StorageDomain) {
  const path='/run/relay/agent.sock'
  const token=readFileSync('/run/secrets/memory_token','utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('无效工作区凭据')
  const history=await openHistory(storage,token)
  const index=messageIndex('/home/node/.dsh/enterprise-recovery',reader,owner,Date.now,gateway,history)
  if(lstatSync(path,{throwIfNoEntry:false})?.isSocket()) unlinkSync(path)
  const server=sourceServer(index,token)
  server.listen(path)
  const timer=setInterval(()=>index.sweep(),3600000).unref()
  const worker=setInterval(()=>void index.tick(),1200).unref()
  return {...index,close:async()=>{
    clearInterval(timer)
    clearInterval(worker)
    server.close()
    await index.drain()
    await history.close()
  }}
}
