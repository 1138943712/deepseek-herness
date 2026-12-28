import { fields, record } from '../../packages/contracts/memory.ts'

/** 工具只接受固定参数或一个受限枚举值。名称、参数约束和动作均由本轮网关提供。 */
type Arg = string | number
export interface ReadCall { id:string; name:string }
export interface Definition<C extends ReadCall> {
  name: C['name']
  description: string
  parameters: object
  parse(id:string,args:unknown): C | undefined
  target(call:C): Arg
}

export function defineQuery<C extends ReadCall,T extends Arg>(name:C['name'],description:string,
  field:string, values:readonly T[], make:(id:string,value:T)=>C, target:(call:C)=>Arg):Definition<C> {
  if (!values.length) throw Error('查询缺少允许的参数')
  return {
    name,description,target,
    parameters:{type:'object',additionalProperties:false,required:[field],
      properties:{[field]:{ type:typeof values[0]==='number' ? 'integer' : 'string', enum:[...values] }}},
    parse(id,args) {
      if (!fields(args,[field])) return
      const value=values.find(item=>item===args[field])
      if (value!==undefined) return make(id,value)
    },
  }
}

export function definitions<C extends ReadCall>(entries:readonly Definition<C>[]) {
  return entries.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
}

interface AssistantMessage {
  role:'assistant'
  content:null | string
  tool_calls:{id:string;type:'function';function:{name:string;arguments:string}}[]
}
interface ToolReply { role:'tool'; tool_call_id:string; content:string }
export type ToolMessage = AssistantMessage | ToolReply
export interface ProposedCall {id:string;name:unknown;args:unknown}
const validId = (value:unknown):value is string=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

/** 丢弃服务商附言和推理，重复参数、调用号、未经授权的名称均不能回传。 */
export function proposedCalls(message:Record<string,unknown>,key:string) {
  const {content,tool_calls:calls}=message
  if (content!=null && (typeof content!=='string' || content.length>2000 || content.includes(key))) return
  if (!Array.isArray(calls) || calls.length<1 || calls.length>6) return
  const proposed:ProposedCall[]=[]
  for (const call of calls) {
    if (!record(call) || (Object.hasOwn(call,'index') && call.index!==proposed.length)
      || call.type!=='function' || !validId(call.id) || call.id.includes(key)
      || !fields(call.function,['name','arguments'])) return
    const {name,arguments:raw}=call.function
    if (typeof raw!=='string' || raw.length>128 || raw.indexOf(':')!==raw.lastIndexOf(':')) return
    let args:unknown
    try {args=JSON.parse(raw)} catch {return}
    proposed.push({id:call.id,name,args})
  }
  return proposed
}

/** 解析服务商响应、恢复本地断点和读库前使用同一套约束。整批通过才可访问业务数据。 */
export function validateBatch<C extends ReadCall>(entries:readonly Definition<C>[],calls:readonly ProposedCall[],previous:Set<string>) {
  if (!calls.length || calls.length>6) return
  const ids=new Set(previous)
  const targets=new Set<Arg>()
  const checked:C[]=[]
  for (const {id,name,args} of calls) {
    if (!validId(id) || ids.has(id)) return
    const entry=entries.find(tool=>tool.name===name)
    if (!entry) return
    const call=entry.parse(id,args)
    if (!call) return
    const target=entry.target(call)
    if (targets.has(target)) return
    ids.add(id)
    targets.add(target)
    checked.push(call)
  }
  return checked
}

export function checkedCalls<C extends ReadCall>(entries:readonly Definition<C>[],batch:unknown,used:Set<string>) {
  if (!Array.isArray(batch) || batch.length>6) return
  const proposed:ProposedCall[]=[]
  for (const call of batch) {
    if (!record(call) || !validId(call.id)) return
    const {id,name,...args}=call
    proposed.push({id,name,args})
  }
  return validateBatch(entries,proposed,used)
}

export async function readBatch<C extends ReadCall>(calls:readonly C[],ids:Set<string>,signal:AbortSignal,read:(call:C)=>Promise<unknown>) {
  const messages:ToolMessage[]=[{role:'assistant',content:null,
    tool_calls:calls.map(({id,name,...args})=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}}))}]
  for (const call of calls) {
    signal.throwIfAborted()
    ids.add(call.id)
    const result=await read(call)
    signal.throwIfAborted()
    messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)})
  }
  return messages
}
