import type { PoolClient } from 'pg'
import type { AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { isAgentLimits,type AgentLimits,type TaskGrade } from '../../packages/contracts/agent-limits.ts'
import { autoBriefRoute } from './team-route.ts'
import { teamInstruction } from './team-instruction.ts'
import { connectorQuery } from './connector-intent.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'

type Route='task'|'lookup'|'chat'
/** 按网关识别的实际流程分级。任何提示词、模型或恢复进程都不能调整原上限。 */
export function grade(text:string,route:Route,project=false):TaskGrade {
  if(project) return 'project'
  if(connectorQuery(text)) return /对比|比较|差异|变化|---/u.test(text)?'analysis':'lookup'
  if(teamInstruction(text)!==undefined || autoBriefRoute(text)) return 'team'
  if(route==='task') return 'analysis'
  if(route==='lookup' || memoryDirectives(text).inquiry) return 'lookup'
  return 'chat'
}
export function cappedPolicy(policy:AgentPolicy,limits:AgentLimits,task:TaskGrade):AgentPolicy {
  if(!isAgentLimits(limits) || limits.configVersion!==policy.configVersion) throw Error('策略已变更，请重新发起')
  return {...policy,maxSteps:Math.min(policy.maxSteps,limits[task])}
}
export async function allocateSteps(db:PoolClient,policy:AgentPolicy,text:string,route:Route,project:boolean) {
  const {rows:[row]}=await db.query('SELECT app.agent_run_limits() AS limits')
  return cappedPolicy(policy,row?.limits,grade(text,route,project))
}
