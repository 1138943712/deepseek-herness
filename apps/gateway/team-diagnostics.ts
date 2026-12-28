import type { AgentStepKind } from '../../packages/contracts/agent-settings.ts'
import { fields, record } from '../../packages/contracts/memory.ts'
import { proposedCalls, type ProposedCall } from './read-tools.ts'

export type TeamDiagnostic='malformed_call'|'nonempty_args'|'duplicate_call'|'multiple_calls'|
  'wrong_tool'|'bad_assignment'|'bad_reply'
export type TeamFailure='timeout'|'cancelled'|'unconfirmed'|'unavailable'|'invalid_output'|'forbidden'|'invalid_arguments'

/** 只诊断已经拒绝的回执。空参解析器会拒绝含多个键的 JSON，在此区分格式错误与非空对象。 */
export function callDiagnostic(message:Record<string,unknown>,calls:ProposedCall[]|undefined,
  name:string,key:string):TeamDiagnostic {
  if(!calls) {
    const raw=message.tool_calls
    if(!Array.isArray(raw) || raw.length!==1 || !record(raw[0]) ||
      !fields(raw[0].function,['name','arguments'])) return 'malformed_call'
    const {name:tool,arguments:args}=raw[0].function
    if(tool!==name || typeof args!=='string' || args.length>128 ||
      !proposedCalls({tool_calls:[{...raw[0],function:{name,arguments:'{}'}}]},key)) return 'malformed_call'
    let value:unknown
    try { value=JSON.parse(args) } catch { return 'malformed_call' }
    return record(value) && Object.keys(value).length ? 'nonempty_args' : 'malformed_call'
  }
  if(calls.some(c=>typeof c.name!=='string' || !c.name.trim())) return 'malformed_call'
  // 每个角色只允许一个无参目标。复用调用号或对同一目标多次提议均为重复。
  if(new Set(calls.map(c=>c.id)).size<calls.length || new Set(calls.map(c=>c.name)).size<calls.length)
    return 'duplicate_call'
  if(calls.length>1) return 'multiple_calls'
  const one=calls[0]
  if(one.name!==name) return 'wrong_tool'
  return record(one.args) && Object.keys(one.args).length ? 'nonempty_args' : 'malformed_call'
}

type Branch={failure?:TeamFailure;diagnostic?:TeamDiagnostic}
type Stop={step:number;cause:'timeout'|'unavailable'|'unconfirmed'}

/** 只返回步骤序号和契约枚举。一个角色的异常不能盖掉同批其他角色的异常。 */
export function batchFailures(firstStep:number,branches:readonly Branch[]) {
  const details:{step:number;kind:AgentStepKind}[]=[]
  const stops:Stop[]=[]
  for(const [offset,{failure,diagnostic}] of branches.entries()) {
    if(!failure) continue
    const step=firstStep+offset
    if(failure==='invalid_arguments' || failure==='invalid_output' || failure==='forbidden')
      details.push({step,kind:failure})
    if(diagnostic) details.push({step,kind:diagnostic})
    // 用户取消由原任务统一登记一次，不能把每个取消的分支都当成回执异常。
    if(failure!=='cancelled') stops.push({step,cause:failure==='timeout' || failure==='unavailable'?failure:'unconfirmed'})
  }
  return {details,stops}
}
