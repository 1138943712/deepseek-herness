import type { AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { usageOf } from './chat-meter.ts'
import { teamStep,type TeamModelOptions,type TeamResult } from './team-model.ts'
import { definitions,proposedCalls,validateBatch } from './read-tools.ts'
import { taskRegistry } from './task-tools.ts'
import { measures,runMeasures,type BranchReceipt } from './branch-proof.ts'
import type { BranchInput } from './branch-input.ts'

/** 分支 26.1。网关只公开已允许的本地工具、核算类型和本次净化的数字。
 * 当前没有工具可用时禁止派发，拒绝自由正文、夹带原始参数、重复调用或事后要求扩权。 */
export async function chooseMeasure(options:TeamModelOptions,policy:AgentPolicy,group:number,input:BranchInput):
  Promise<TeamResult<BranchReceipt>> {
  const registry=taskRegistry(measures(input,policy))
  if(!registry.length || !Number.isSafeInteger(group) || group<1 || group>5)
    return {failure:'forbidden',inputTokens:null,outputTokens:null}
  const system=[
    '你是本次分工的数值核算员。选择适合 measure 的已开放只读工具，必须调用原生函数，优先选一个。网关已绑定本次数值，参数只填 {}，禁止传递文字或数字，不要输出正文。',
    input.kind==='expense'?'核对各项开支合计及预算差额。perPerson 为真时使用人数计算分项。网关会由总额核对预算差额。':'精确计算 expression 的值。',
  ].join('\n')
  const {key,request,signal,maxTokens,requestTimeoutMs}=options
  const result=await teamStep({key,request,signal,maxTokens:Math.min(512,maxTokens),requestTimeoutMs},
    system,JSON.stringify({group,measure:input}),definitions(registry),{temperature:0},{choose:true})
  if(result.failure) return result
  const message=result.value
  const usage=usageOf(result)
  if(message.content!=null && message.content!=='') return {...usage,failure:'invalid_output',diagnostic:'malformed_call'}
  const proposed=proposedCalls(message,key)
  if(!proposed) return {...usage,failure:'invalid_arguments',diagnostic:'malformed_call'}
  if(proposed.some(p=>!registry.some(tool=>tool.name===p.name)))
    return {...usage,failure:'forbidden',diagnostic:'wrong_tool'}
  const calls=validateBatch(registry,proposed,new Set())
  if(!calls) return {...usage,failure:'invalid_arguments',diagnostic:proposed.length===1?'nonempty_args':'duplicate_call'}
  if(signal.aborted) return {...usage,failure:'cancelled'}
  const receipt=runMeasures(calls,policy,input,key)
  return receipt?{...usage,value:receipt}:{...usage,failure:'forbidden',diagnostic:'bad_reply'}
}
