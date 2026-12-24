import { randomUUID } from 'node:crypto'
import { gateway } from './gateway.ts'
import { imageTool, imageTurn, type ImageContext, type ImageTurn, type Session } from './image.ts'

export const name='enterprise-memory'
export const inject=['sessions','systemPrompt','llm','agents','tools']
interface Event { type:string; data:unknown; surfaceOp?:string }
interface Context extends ImageContext {
  on(event:'session/event', listener:(session:Session,event:Event)=>void):void
  on(event:'llm/stream', listener:(options:{sessionId?:string},next:()=>AsyncIterable<unknown>)=>AsyncIterable<unknown>):void
  sessions:{get(id:string):Session|undefined}
  systemPrompt:{context(item:{name:string;order:number;interpolate:false;text(input:{session?:Session}):string}):void}
}
interface Turn { marker:string; input?:{text:string; eventId:string}; ready?:Promise<boolean>; image?:ImageTurn }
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

export async function exchange(path:'/turn'|'/context',body:object):Promise<string> {
  const result=await gateway(path,body)
  if(result.status!==(path==='/turn'?204:200)) throw Error('记忆暂时不可用')
  return result.body
}

/** 持久动态上下文不含规则正文。每轮随机标识只供同一实例的模型适配层在交付前解析。 */
export function apply(ctx:Context) {
  const turns=new WeakMap<Session,Turn>()
  ctx.tools.register(imageTool(ctx.agents, session=>turns.get(session)?.image))
  ctx.on('session/event',(session,event)=>{
    if(session.header.origin==='subagent') return
    if(event.type==='turn/start') turns.set(session,{marker:randomUUID()})
    if(event.type==='turn/end') turns.delete(session)
    const turn=turns.get(session)
    if(!turn || event.type!=='user/message'||event.surfaceOp!=='append') return
    // 宿主把其他提醒也追加成 user/message。它们既不能建立新指令也不能清空已核实的本轮输入。
    // 只有真正的用户事件才会重置状态，其中非本人输入仍由 ownerMessage 拒绝。
    if(!userSource(event.data)) return
    turn.input=ownerMessage(event.data)
    turn.ready=undefined
    turn.image=undefined
    if(turn.input) {
      // 以已落入实时会话的消息为提交点，不依赖特定模型适配器是否携带 sessionId。
      turn.ready=exchange('/turn',{...turn.input,sessionId:session.id,marker:turn.marker})
        .then(()=>true,()=>{ console.error('本轮未能确认记忆服务'); return false })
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

/** 工作区本地模拟服务按实时快照读取一轮已授权数据。只展示本轮回执，旧快照不能恢复规则。 */
export async function memoryReply(marker:string):Promise<string> {
  try {
    const result:unknown=JSON.parse(await exchange('/context',{marker}))
    if(object(result) && typeof result.notice==='string' && typeof result.label==='string'
      && Array.isArray(result.rules) && result.rules.every(x=>typeof x==='string')) {
      const items=result.rules
      return result.notice+(items.length ? result.label+' '+items.length+' 项记忆。'+items.join('、')+'。':'')
    }
  } catch { /* 固定降级文案，避免把套接字错误或原始正文带入对话。 */ }
  return '记忆暂时不可用，本轮未采用记忆。'
}
