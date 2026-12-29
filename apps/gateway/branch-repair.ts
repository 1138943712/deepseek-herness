import { factIssue,type FactIssue } from './branch-facts.ts'
import { proofText,type Proof } from './branch-proof.ts'
import { normalizedUnits } from './branch-scalar.ts'
import type { WorkGraph } from './team-graph.ts'

// 密文断点只保存固定原因码，重做时不转交其他组的私有原话和工具细节。
export const factFeedback:Record<`fact_${FactIssue['field']}`,string>={
  fact_people:'参与人数有误。按本轮明确人数安排，不要把分组人数和工作人员算成活动总人数。未提供时勿另报人数。',
  fact_budget:'预算上限有误，勿把预算写成人均金额或合计。仅描述方案。',
  fact_total:'总费用有误。请移除自行计算的金额，改用已核算的结论。',
  fact_balance:'结余有误。勿自行计算或把超支写作结余。',
  fact_deficit:'超支额有误。勿自行计算或把结余写作缺口。',
  fact_price:'单价有误。不要将单价与小计混写，省略金额。',
  fact_subtotal:'分项小计有误。不要将单价与小计混写，省略金额。',
  fact_limit:'调整上限有误。不要将可调价格当作已执行的单价。',
  fact_direction:'预算结论与核算冲突。区分当前开支与调整建议，未提供数字时不要断言结余或超支。',
  fact_unknown:'存在未经核实的金额，不要引入未经确认的费用、币种或分摊口径。',
  fact_result:'算式结果有误。省略手算过程与结果，按已核实的前提写作。',
}
export function correctionFor(issue:string) {
  return Object.entries(factFeedback).find(([code])=>code===issue)?.[1]
}

/** 仅删除完整、独立且与本轮凭据逐字相同的首尾段。正文及矛盾段均须复核。 */
export function withoutLedger(body:string,proof?:Proof) {
  if(!proof) return body
  const ledger=proofText(proof)
  const text=body.trim()
  if(text.startsWith(ledger+'\n\n')) return text.slice(ledger.length).trim()
  if(text.endsWith('\n\n'+ledger)) return text.slice(0,-ledger.length).trim()
  return body
}

function culprit(proof:Proof,body:string,issue:FactIssue) {
  for(const raw of normalizedUnits(body.replace(/[ \t*_`\p{Cf}]/gu,'')).split(/[,。;!?\r\n、]/u)) {
    const fault=factIssue(proof,raw)
    if(!fault || fault.field!==issue.field || fault.item!==issue.item) continue
    // 金额或人数不同视为两个独立问题。无法识别的字段要求整条原样匹配。
    if(issue.field==='unknown' || issue.field==='result') return raw
    if(issue.field==='direction') return 'direction'
    const values=[...raw.matchAll(issue.field==='people'?/(\d+)(?:人|名|位)/gu:/(\d+(?:\.\d+)?)元/gu)]
    return values.length===1?values[0][1]:raw
  }
}

/** 只让确认传递了同一冲突的分工及下游重做。仅合稿产生的错误保留所有分工。 */
export function factRepair(proof:Proof,body:string,graph:WorkGraph,parts:string[]) {
  const issue=factIssue(proof,body)
  if(!issue) return
  const token=culprit(proof,body,issue)
  const redo=graph.groups.flatMap((ids,i)=>token && culprit(proof,parts[i],issue)===token?[ids[0]]:[])
  return {issue:'fact_'+issue.field,redo}
}
