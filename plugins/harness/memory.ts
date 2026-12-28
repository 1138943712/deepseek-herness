import { randomUUID } from 'node:crypto'
import { finalMessage, startSourceBridge, userCancelled, workspaceReader, type MessageReader, type SessionAccess } from './agent-source.ts'
import type { StorageDomain } from './agent-history.ts'
import { gateway } from './gateway.ts'
import { imageTool, imageTurn, type ImageContext, type ImageTurn, type Session } from './image.ts'

export const name='enterprise-memory'
export const inject=['sessions','sessionQuery','sessionData','storageDomain','systemPrompt','llm','agents','tools']
interface Event { seq:number; type:string; data:unknown; surfaceOp?:string; sourceEventSeqs?:readonly number[] }
interface Context extends ImageContext {
  on(event:'session/event', listener:(session:Session,event:Event)=>void):void
  on(event:'llm/stream', listener:(options:{sessionId?:string},next:()=>AsyncIterable<unknown>)=>AsyncIterable<unknown>):void
  sessions:SessionAccess['sessions']
  sessionData:SessionAccess['sessionData']
  storageDomain:StorageDomain
  sessionQuery:MessageReader
  effect(install:()=>()=>void):unknown
  systemPrompt:{context(item:{name:string;order:number;interpolate:false;text(input:{session?:Session}):string}):void}
}
interface Turn { number:number; answered:boolean; marker:string; input?:{text:string; eventId:string}; ready?:Promise<boolean>; image?:ImageTurn }
function object(x:unknown):x is Record<string,unknown>{return typeof x==='object' && x!==null && !Array.isArray(x)}

/** 只使用宿主实时追加的本人输入。模型、回放、工具、引用来源和二进制附件不作依据。 */
export function userSource(message:unknown) {
  return object(message) && object(message.source) && message.source.kind==='user'
}
export function ownerMessage(message:unknown) {
  if(!object(message)||message.role!=='user'||typeof message.id!=='string'||!message.id||
    !object(message.source)||message.source.kind!=='user'||typeof message.source.rpcId!=='string'||
    !message.source.rpcId||Object.hasOwn(message.source,'principal')||!Array.isArray(message.content)) return
  const blocks:string[]=[]
  for(const block of message.content){
    if(!object(block)) return
    if(block.type==='text' && typeof block.text==='string') blocks.push(block.text)
    else if(block.type!=='image' && block.type!=='file') return
  }
  const text=blocks.join('\n')
  return {eventId:message.id,text:text.length<=4000 && Array.from(text).length<=2000 ? text:''}
}

async function registerTurn(body:object):Promise<void> {
  const result=await gateway('/turn',body)
  if(result.status!==204) throw Error('记忆暂时不可用')
}

/** 持久动态上下文不含规则正文。每轮随机标识只供同一实例的模型适配层在交付前解析。 */
export async function apply(ctx:Context) {
  const sources=await startSourceBridge(workspaceReader(ctx.sessionQuery,ctx),ownerMessage,ctx.storageDomain)
  ctx.effect(()=>sources.close)
  bindMemory(ctx,sources)
}

export function bindMemory(ctx:Context,sources:Pick<Awaited<ReturnType<typeof startSourceBridge>>,'begin'|'finish'>,register=registerTurn) {
  const turns=new WeakMap<Session,Turn>()
  ctx.tools.register(imageTool(ctx.agents, session=>turns.get(session)?.image))
  ctx.on('session/event',(session,event)=>{
    if(session.header.origin==='subagent') return
    if(event.type==='turn/start' && object(event.data) && typeof event.data.turn==='number')
      turns.set(session,{marker:randomUUID(),number:event.data.turn,answered:false})
    const turn=turns.get(session)
    if(!turn) return
    if(event.type==='assistant/message') turn.answered=finalMessage(event.data)
    if(event.type==='turn/end') {
      turns.delete(session)
      const complete=turn.answered && object(event.data) && object(event.data.reason)
        && event.data.reason.kind==='completed'
      // 会话的取消意图来自宿主事件，浏览器或套接字断开不代表用户取消。
      void sources.finish(turn.marker,userCancelled(event.data),async()=>{
        if(!complete || !await turn.ready) return false
        return ctx.sessions.flush(session)
      }).catch(()=>console.error('本轮交付状态暂无法核实'))
      return
    }
    if(event.type!=='user/message'||event.surfaceOp!=='append') return
    // 宿主把其他提醒也追加成 user/message。它们既不能建立新指令也不能清空已核实的本轮输入。
    // 只有真正的用户事件才会重置状态，其中非本人输入仍由 ownerMessage 拒绝。
    if(!userSource(event.data)) return
    // 首条消息沿用宿主预先生成的快照。后续插入的本人消息不得与前一事件共用兑换标识。
    if(turn.input) {
      // 同轮插入新要求时，旧消息单独终结。旧断点不得在重启后重新执行。
      void sources.finish(turn.marker,true,async()=>false).catch(()=>console.error('原请求取消状态暂无法核实'))
      turn.marker=randomUUID()
      turn.answered=false
    }
    turn.input=event.sourceEventSeqs===undefined ? ownerMessage(event.data) : undefined
    turn.ready=undefined
    turn.image=undefined
    if(turn.input) {
      // 以已落入实时会话的消息为提交点，不依赖特定模型适配器是否携带 sessionId。
      const pureText=object(event.data) && Array.isArray(event.data.content) &&
        event.data.content.every(x=>object(x) && x.type==='text')
      const original={...turn.input,sessionId:session.id,marker:turn.marker,pureText,recoveryVersion:3}
      turn.ready=(async()=>{
        if(pureText && original.text.trim()) {
          // 先等宿主持久化本人消息，再登记坐标和后台任务。事件监听本身不重放。
          await Promise.resolve()
          if(!await ctx.sessions.flush(session)) throw Error('原消息尚未保存')
          if(turns.get(session)!==turn || original.marker!==turn.marker) return false
          sources.begin({sessionId:session.id,eventId:original.eventId,marker:original.marker,seq:event.seq,turn:turn.number})
        }
        await register(original)
        return true
      })().catch(()=>{ console.error('本轮未能确认记忆服务'); return false })
      turn.image=imageTurn(session,event.data,turn.input,turn.ready)
    }
  })
  ctx.systemPrompt.context({name:'enterprise-memory',order:810,interpolate:false,
    text:({session})=>{
      const turn=session && turns.get(session)
      return turn ? 'PILOT_MEMORY_'+turn.marker+(turn.image?' PILOT_IMAGE_READY':'') : ''
    }})
  ctx.on('llm/stream',(options,next)=>{
    const session=options.sessionId && ctx.sessions.get(options.sessionId)
    const turn=session ? turns.get(session):undefined
    if(!session || !turn?.input) return next()
    // 工具循环、同轮重试只等待原登记，不重复提交。
    const ready=turn.ready
    return (async function*(){await ready;yield* next()})()
  })
}
