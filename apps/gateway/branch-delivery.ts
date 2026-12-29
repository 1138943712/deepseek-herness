import { lessonOptions } from '../../packages/contracts/work-records.ts'
import { proofText,type Proof } from './branch-proof.ts'
import { factIssue,factTitle } from './branch-facts.ts'
import { finalizeBrief } from './team-numbers.ts'
import { lengthRule,visibleLength } from './team-budget.ts'
import type { BriefConstraints } from './team-constraints.ts'

/** 本人新要求在同一任务内优先。只允许预定义样式，不将任意补充文本拼入系统提示。 */
export interface Handoff {evidence?:Proof;amendment?:string}
export function handoff({evidence,amendment}:Handoff={}) {
  const style=amendment && lessonOptions.includes(amendment)?amendment:undefined
  const instructions=[
    style?'amendment 为本轮最新排版要求，在满足已核实约束的前提下优先于历史排版偏好。':'',
    evidence?'evidence 为本轮只读工具核验的结果。网关将按要求的顺序添加精确核算段及用户要求的费用表。核算部分已另行完成。正文只写执行安排和分析，用“在预算内”或“超出预算”说明结论，禁止写任何金额（包括原预算）、公式或运算结果。不要把核算段缺失视为遗漏。以 evidence 为准，不沿用上一版数值。':'',
    evidence?.kind==='expense'?(evidence.balance.startsWith('-')?
      '现有分项超支。明确说明约束冲突并建议如何调整，不得声称已满足预算。':'已知开支在预算内，不得编造额外收费。'):'',
  ].filter(Boolean)
  return {guidance:instructions.join('\n'),data:{...evidence?{evidence}:{},...style?{amendment:style}:{}}}
}

export function conflicts(proof:Proof,draft:string,_final=false) {
  return !!factIssue(proof,draft)
}

export function deliverChecked(question:string,constraints:BriefConstraints,body:string,evidence?:Proof) {
  if(!evidence) return finalizeBrief(question,constraints,body)
  const issue=factIssue(evidence,body)
  if(issue)
    return {reason:evidence.kind==='expense'?'budget' as const:'other' as const,
      answer:'正文与本轮核算结果冲突，已隐藏草稿。请核对'+factTitle(issue)+'。'}
  const checked=finalizeBrief(question,constraints,body,evidence.kind==='expense'?evidence.items.map(item=>item.label):undefined)
  if(checked.reason) return checked
  const sections=[checked.answer.trim(),proofText(evidence)]
  if(/(?:先|首先|第一步)(?:请|要|做|进行)?(?:计算|核算|测算|汇总)/u.test(question)) sections.reverse()
  const answer=sections.join('\n\n')
  const rule=lengthRule(question),n=visibleLength(answer)
  if(answer.length>12000 || rule && (n>rule.max || n<rule.min))
    return {reason:'length' as const,answer:'正文和核算结果合并后不符合篇幅要求。请调整篇幅后继续。'}
  return {answer}
}
