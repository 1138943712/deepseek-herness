import { agentSettingsPath } from './agent-settings.ts'

export const limitsPath=agentSettingsPath+'/limits'
export interface AgentLimits {
  configVersion:number
  chat:number
  lookup:number
  analysis:number
  team:number
  project:number
}
export type TaskGrade=Exclude<keyof AgentLimits,'configVersion'>
export const limitNames={chat:'普通问答',lookup:'简单查询',analysis:'数据分析',team:'多分支协作',project:'项目续作'} as const

export function isAgentLimits(raw:unknown):raw is AgentLimits {
  const positive=(value:unknown,max:number)=>typeof value==='number' && Number.isInteger(value) && value>=1 && value<=max
  if(!raw || typeof raw!=='object' || Array.isArray(raw) || Object.keys(raw).length!==6 ||
     !Object.hasOwn(raw,'configVersion') || !positive((raw as AgentLimits).configVersion,2147483647)) return false
  return ['chat','lookup','analysis','team','project'].every(key=>Object.hasOwn(raw,key) &&
    positive((raw as Record<string,unknown>)[key],32))
}
