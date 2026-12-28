import type { PoolClient } from 'pg'
import {
  agentStepCodes, agentToolCodes, deliveryReasonCodes, isAgentPolicy, type AgentPolicy, type AgentStepKind,
} from '../../packages/contracts/agent-settings.ts'

/** 运行角色和管理角色复用数字工具码映射。缺少策略或出现未知码时禁止按默认值开放工具。 */
export function parseAgentPolicy(input:unknown):AgentPolicy {
  if (!input || typeof input!=='object' || !('disabledTools' in input)) throw Error('执行策略不可用')
  const {disabledTools,...fields}=input
  const codes:number[]=Object.values(agentToolCodes)
  if (!Array.isArray(disabledTools) || disabledTools.some(code=>!codes.includes(code)) ||
      new Set(disabledTools).size!==disabledTools.length) throw Error('工具策略不可用')
  const tools=Object.fromEntries(Object.entries(agentToolCodes).map(([name,code])=>[name,!disabledTools.includes(code)]))
  const policy={...fields,tools}
  if (!isAgentPolicy(policy)) throw Error('执行策略格式异常')
  return policy
}

export async function readAgentPolicy(db:PoolClient):Promise<AgentPolicy> {
  const result=await db.query<{policy:unknown}>('SELECT app.agent_runtime_policy() AS policy')
  return parseAgentPolicy(result.rows[0]?.policy)
}

/** 在当前员工短事务中追加脱敏事件。每步可对应多项工具和重试；不存入未知工具名。 */
export async function recordAgentStep(
  db:PoolClient,eventKey:string,step:number,kind:AgentStepKind,elapsedMs?:number,tool?:string,
):Promise<void> {
  const code=Object.entries(agentToolCodes).find(([name])=>name===tool)?.[1]??null
  await db.query('INSERT INTO app.agent_step_event(event_key,step_no,kind_code,elapsed_ms,tool_code) VALUES ($1,$2,$3,$4,$5)',
    [eventKey,step,agentStepCodes[kind],elapsedMs===undefined?null:Math.max(0,Math.round(elapsedMs)),code])
}

/** 原因随同一个 290 事件提交，不能另记一次调用，也不接受模型提供的分类。 */
export async function recordDeliveryIssue(db:PoolClient,eventKey:string,step:number,reason:keyof typeof deliveryReasonCodes) {
  await db.query('INSERT INTO app.agent_step_event(event_key,step_no,kind_code,delivery_reason_code) VALUES ($1,$2,$3,$4)',
    [eventKey,step,agentStepCodes.quality_clarify,deliveryReasonCodes[reason]])
}
