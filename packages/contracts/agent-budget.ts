import { agentSettingsPath } from './agent-settings.ts'

export const budgetPath=agentSettingsPath+'/budget'
export interface AgentBudget {
  configVersion:number
  taskCny:string|null
  dayCny:string|null
  parallelLimit:number
}

// 前端复用相同校验。金额走十进制字符串，空值表示未设置，零明确阻断。
export function isAgentBudget(value:unknown):value is AgentBudget {
  const amount=(v:unknown)=>v===null || typeof v==='string' && /^(?:0|[1-9]\d{0,5})(?:\.\d{1,4})?$/u.test(v)
  const integer=(v:unknown,max:number)=>typeof v==='number' && Number.isInteger(v) && v>0 && v<=max
  return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===4 &&
    'configVersion' in value && integer(value.configVersion,2147483647) &&
    'parallelLimit' in value && integer(value.parallelLimit,5) &&
    'taskCny' in value && amount(value.taskCny) && 'dayCny' in value && amount(value.dayCny)
}
