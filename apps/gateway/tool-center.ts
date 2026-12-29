import { agentToolCodes, agentToolLabels, type AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { isTaskToolName, type TaskToolName, type TaskInput } from '../../packages/contracts/task-tools.ts'
import { taskPolicies, runTaskTool } from './task-tools.ts'

type Tool = keyof typeof agentToolCodes

/** 工具目录只描述能力上限。参数中的序号和主题仍由当前会话的列表回执动态收窄。 */
export const toolCatalog = (Object.keys(agentToolCodes) as Tool[]).map(name=>{
  const code=agentToolCodes[name]
  const local=isTaskToolName(name)
  const scope=local?'本轮数据':code<=20?'本人记忆':'本人当前会话'
  const args=local || code===30?'无参数':code===10?'允许的主题':'本轮列表序号'
  return {name,code,label:agentToolLabels[code],scope,args,readonly:true,cost:0,
    timeoutMs:local?taskPolicies[name].timeoutMs:5000,mcp:local}
})

export function permitsTool(policy:AgentPolicy,name:string):boolean {
  return Object.hasOwn(agentToolCodes,name) && Object.hasOwn(policy.tools,name) && policy.tools[name]===true &&
    (policy.memoryEnabled || name!=='list_personal_preferences' && name!=='get_preference')
}

/** 本地处理不连接外部资源，限定输入行数与算式复杂度，再验证结果在时限内产生。 */
export function computeTool(policy:AgentPolicy,name:TaskToolName,input:TaskInput,text:string,now=performance.now.bind(performance)) {
  if(!isTaskToolName(name) || !permitsTool(policy,name)) throw Error('工具未开放')
  const start=now()
  const data=runTaskTool(name,input,text)
  if(now()-start>taskPolicies[name].timeoutMs) throw Error('本地工具处理超时')
  return data
}
