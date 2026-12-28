import { budgetIssues, lengthRule, visibleLength } from './team-budget.ts'
import { briefViolations, type BriefConstraints } from './team-constraints.ts'
import { scheduleIssues } from './team-schedule.ts'

// 起草、综合和校验沿用同一固定约定，员工原话只进入用户消息。
export const scheduleGuidance='排班每场只写一次，逐行列场次、起止钟点、人数、场地和值守。换场和总用时用分钟表示。服从用户指定格式。'

const labels:Record<string,string>={
  missing_name:'缺少指定名称',invented_name:'出现原话未提供的全称',quantity_conflict:'资源数量超出原要求',
  condition_conflict:'主方案不符合硬条件',forbidden_format:'使用了禁止的格式或内容',
  budget_limit:'开支超过预算上限',budget_items:'开支明细项数或合计缺失',budget_mismatch:'分项之和与合计不符',
  seat_capacity:'单场人数超过容量',attendance:'分场人数与总人数不符',schedule_overlap:'要求错时的场次发生重叠',
  total_duration:'总用时与实际排班起止时间不符',attendance_conflict:'排班覆盖全员但结论称不能全员参加',
  session_duration:'单场时长不符',changeover:'换场时间不足',time_window:'超出可用时间',
  schedule_missing:'缺少可核对的场次起止时间或分场人数',schedule_impossible:'原场次、人数或时长无法同时满足',
}

function numericChecks(question:string,answer:string) {
  return [...new Set([...budgetIssues(question,answer),...scheduleIssues(question,answer)])].map(code=>{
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

export function checkDelivery(question:string,constraints:BriefConstraints,answer:string) {
  const issues=numericChecks(question,answer)
  for(const code of briefViolations(constraints,answer)) {
    if(code==='quantity_conflict' && issues.includes(labels.budget_limit)) continue
    issues.push(labels[code]??'需确认原始条件')
  }
  return issues
}
