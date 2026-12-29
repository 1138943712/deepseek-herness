import type { deliveryReasonCodes } from '../../packages/contracts/agent-settings.ts'
import { renderStructured, structuredPlan } from './team-structured.ts'
import { budgetScope,scopeConflict } from './team-budget-scope.ts'
import { budgetIssues, lengthRule, requirements, unquoted, visibleLength } from './team-budget.ts'
import { briefViolations, type BriefConstraints } from './team-constraints.ts'
import { violatesFixedProcess } from './team-contradiction.ts'
import { scheduleIssues } from './team-schedule.ts'

// 仅用本轮任务类型选择固定模板。禁止将员工原文或具体数值拼进系统消息。
export function writingGuidance(question:string) {
  const rules=['写活动方案时，已给出的专名即为本次显示全名，逐字使用即可。除非明确要求查证登记名，不要为此要求补充信息。']
  if(/排班|排期|错时|错峰|换场|转场|每[场轮批]|时刻表|时间表|分批/u.test(question))
    rules.push('排班每场只写一次，逐行列场次、起止钟点、人数、场地和值守。换场和总用时用分钟表示。核对每场容量、累计人数、值守及错时，区分总用时和可用时间。未知参数给出成立条件，勿假设两室等容或两场必够。')
  if(/预算|经费|开支|支出|费用|成本/u.test(question))
    rules.push('按要求逐笔列分项金额，每笔写作“项目名 数字元”，用顿号分隔，末尾单列“合计 数字元”。未要求时勿重复列合计、上限和余额。')
  return rules.join('')+'用户指定的格式优先。'
}

const labels:Record<string,string>={
  missing_name:'缺少指定名称',invented_name:'出现原话未提供的全称',quantity_conflict:'资源数量超出原要求',
  condition_conflict:'主方案不符合硬条件',forbidden_format:'使用了禁止的格式或内容',
  budget_limit:'开支超过预算上限',budget_items:'开支明细项数或合计缺失',budget_mismatch:'分项之和与合计不符',
  seat_capacity:'单场人数超过容量',attendance:'分场人数与总人数不符',schedule_overlap:'要求错时的场次发生重叠',
  total_duration:'总用时与实际排班起止时间不符',attendance_conflict:'排班与全员出席要求或结论不符',
  session_duration:'单场时长不符',changeover:'换场时间不足',time_window:'超出可用时间',
  schedule_missing:'缺少可核对的场次起止时间或分场人数',schedule_impossible:'原场次、人数或时长无法同时满足',
}

// 工具已提供完整账目时只核对实际科目与禁购条件，篇幅由调用方按拼接后的成稿重验。
function financialIssues(question:string,answer:string,verifiedLedger?:string[]) {
  if(!verifiedLedger) return budgetIssues(question,answer)
  const source=unquoted(question)
  const {expected}=requirements(source)
  return expected && expected!==verifiedLedger.length || scopeConflict(budgetScope(source),verifiedLedger,unquoted(answer))
    ?['budget_items']:[]
}

function numericChecks(question:string,answer:string,verifiedLedger?:string[]) {
  return [...new Set([...financialIssues(question,answer,verifiedLedger),...scheduleIssues(question,answer)])].map(code=>{
    if(code==='length_limit') {
      const rule=lengthRule(question)
      if(rule) return '正文计 '+visibleLength(answer)+' 字，要求 '+rule.min+' 至 '+rule.max+' 字'
    }
    return labels[code]??'需确认数量和时间'
  })
}

// 校验员只能看本轮确定性发现。提示不是额外的模型步骤，修订稿仍按完整原话重新计算。
export function numericFeedback(question:string,draft:string) {
  const localCheck=numericChecks(question,draft)
  return localCheck.length?{localCheck}:{}
}

export function checkDelivery(question:string,constraints:BriefConstraints,answer:string,verifiedLedger?:string[]) {
  const issues=numericChecks(question,answer,verifiedLedger)
  for(const code of briefViolations(constraints,answer)) {
    if(code==='quantity_conflict' && issues.includes(labels.budget_limit)) continue
    issues.push(labels[code]??'需确认原始条件')
  }
  if(violatesFixedProcess(question,answer)) issues.push('未遵守指定流程或顺序')
  return issues
}

type Reason=keyof typeof deliveryReasonCodes
function rejected(reason:Reason,issues:string[]) {
  return {reason,answer:'已隐藏未通过核对的草稿。'+issues.join('。')+'。请确认这些要求是否需要调整。'}
}

/** 账目只归到一个主因。多项不符仍向本人说明，原因来自本地校验码，不匹配模型原文。 */
export function finalizeBrief(question:string,constraints:BriefConstraints,body:string,verifiedLedger?:string[]):{reason?:Reason;answer:string} {
  const plan=structuredPlan(question)
  if(plan) {
    const answer=body.trim() && renderStructured(question,body)
    if(answer) return {answer}
    const n=visibleLength(body)
    if(n<plan.bodyMin || n>plan.bodyMax) return rejected('length',['文字段落未满足指定篇幅'])
    return rejected('structure',['文字段落与独立核算结果未能通过一致性检查'])
  }
  const issues=checkDelivery(question,constraints,body,verifiedLedger)
  if(!issues.length) return {answer:body}
  const [code]=financialIssues(question,body,verifiedLedger)
  if(code) return rejected(code==='length_limit'?'length':'budget',issues)
  if(scheduleIssues(question,body).length) return rejected('schedule',issues)
  const [other]=briefViolations(constraints,body)
  return rejected(other==='missing_name' || other==='invented_name'?'name':'other',issues)
}
