import { lessonOptions } from '../../packages/contracts/work-records.ts'
import { proofText,type Proof } from './branch-proof.ts'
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

const canonical=(s:string)=>s.replace(/(\.\d*?)0+$/u,'$1').replace(/\.$/u,'')

// 审稿时仅豁免已核对的带标签金额。不能只用“数值见过”作为条件，例如预算不等于餐费。
function unverifiedPrices(proof:Extract<Proof,{kind:'expense'}>,text:string) {
  const known=new Map([
    ...['总预算','预算','总经费','经费'].map(label=>[label,proof.budget] as const),
    ...['总费用','总开支','合计','总计','总支出'].map(label=>[label,proof.total] as const),
    ...(proof.balance.startsWith('-')?['超支','缺口']:['结余','余额','节余'])
      .map(label=>[label,proof.balance.replace(/^-/u,'')] as const),
  ])
  const priced=/(总预算|预算|总经费|经费|总费用|总开支|合计|总计|总支出|超支|缺口|结余|余额|节余)(?:上限|总额)?[为是:]?(\d{1,16}(?:\.\d{1,4})?)元/gu
  const rest=text.replace(priced,(full,label:string,n:string,at:number)=>{
    if(known.get(label)!==canonical(n) || /(?:上限|总额)/u.test(full) && !/预算|经费/u.test(label) ||
      /(?:额外|增加|新增|减少|下调|上调|追加|另付|调整|改变|每人|每人总|人均|每位|每项|超|超过|超出|低于|高于|不等于|不是|并非|非)$/u.test(text.slice(0,at)) ||
      /^(?:每|\/|一人|一位|一份|一个|[+×÷=])/u.test(text.slice(at+full.length))) return full
    return '已核验'
  }).replace(/(^|[，,。;:!?（(]|在|按|以|依据|根据|不超过|控制在)(\d{1,16}(?:\.\d{1,4})?)元的?(?:总预算|预算|经费)/gu,
    (full,lead:string,n:string)=>canonical(n)===proof.budget?lead+'已核验':full)
  return /[¥$]|(?:[\d一二三四五六七八九十百千万零两壹贰叁肆伍陆柒捌玖拾佰仟]+)(?:元|块钱|角钱|分钱|圆)|(?:总预算|预算|合计|总费用|支出|结余|余额|超支|经费)[为是:=约]*\d+(?![\d人位名])/u.test(rest)
}

/** 拒绝未授权报数及与核验结果相反的断言。只有通过本地复查后才追加原工具的核算段。 */
export function conflicts(proof:Proof,draft:string,final=false) {
  const compact=draft.normalize('NFKC').replace(/[\s*_`\p{Cf}]/gu,'')
  if(proof.kind==='expression') {
    // 保留表达式中的乘号，避免 Markdown 清理将 12*38 误作 1238。
    const normalize=(s:string)=>s.normalize('NFKC').replace(/[\s_`\p{Cf}]/gu,'')
      .replaceAll('×','*').replaceAll('÷','/')
    const quoted=normalize(draft).split(normalize(proof.expression))
    return quoted.slice(1).some(value=>/^[=≈]/u.test(value) && value.match(/^[=≈]([-+]?\d+(?:\.\d+)?)/u)?.[1]!==proof.value) ||
      [...compact.matchAll(/(?:结果|答案|得数)[为是:=约]*([+-]?\d+(?:\.\d+)?)/gu)].some(m=>m[1]!==proof.value)
  }
  const over=proof.balance.startsWith('-')
  const claims=compact.split(/[，,。;；!?]/u).filter(part=>!/(?:如果|假如|若|一旦|假设|建议|务必|争取|尽量|避免|力求)|(?:不足|超支|超出预算)时/u.test(part))
  if(claims.some(part=>over ?
    /(?:预算|经费)(?:仍|还|完全)?(?:充足|有余|足够|足以|盈余|结余)|(?:未|没|无|不)(?:有|会|发生)?(?:超支|超出预算|超预算)|(?:满足|符合|低于)(?:总)?预算|控制在(?:总)?预算内/u.test(part):
    /(?:原方案|当前|实际|开支|费用|总额|预算)(?:已|将|存在)?(?:超支|超额|不足|超出预算|超预算)/u.test(part))) return true
  if(proof.people && [...compact.matchAll(/(?:参与人数|参加人数|总人数|本次共|共计|共)[为是:]?(\d+)人/gu)]
    .some(m=>Number(m[1])!==proof.people)) return true
  if(final && unverifiedPrices(proof,compact)) return true
  const allowed=new Set([proof.budget,proof.total,proof.balance.replace(/^-/u,''),proof.adjustment?.maxPrice,
    ...proof.items.flatMap(item=>[item.price,item.subtotal])])
  for(const m of compact.matchAll(/([+-]?\d+(?:\.\d+)?)元/gu)) {
    const value=canonical(m[1])
    if(!allowed.has(value)) return true
    const before=compact.slice(0,m.index).replace(/(?:为|是|:|约|共|每人|人均|人民币)+$/u,'')
    const line=proof.items.find(item=>before.endsWith(item.label))
    if(line && (value!==line.subtotal && value!==line.price ||
      /(?:每人|人均|每位)/u.test(before.slice(-line.label.length-3)) && value!==line.price)) return true
  }
  for(const match of compact.matchAll(/(合计|总计|总费用|总支出|总开支|预算|结余|余额|节余|剩余|超支|缺口)[为是:=约]*([0-9]+(?:\.\d+)?)元/gu)) {
    const balance=/结余|余额|节余|剩余|超支|缺口/u.test(match[1])
    if(balance && over!==/超支|缺口/u.test(match[1])) return true
    const expected=balance?proof.balance.replace(/^-/u,''):match[1]==='预算'?proof.budget:proof.total
    if(canonical(match[2])!==expected) return true
  }
  return false
}

export function deliverChecked(question:string,constraints:BriefConstraints,body:string,evidence?:Proof) {
  if(!evidence) return finalizeBrief(question,constraints,body)
  if(conflicts(evidence,body,true))
    return {reason:evidence.kind==='expense'?'budget' as const:'other' as const,
      answer:'正文与本轮核算结果冲突，已隐藏草稿。请确认数字和计量单位。'}
  const checked=finalizeBrief(question,constraints,body)
  if(checked.reason) return checked
  const sections=[checked.answer.trim(),proofText(evidence)]
  if(/(?:先|首先|第一步)(?:请|要|做|进行)?(?:计算|核算|测算|汇总)/u.test(question)) sections.reverse()
  const answer=sections.join('\n\n')
  const rule=lengthRule(question),n=visibleLength(answer)
  if(answer.length>12000 || rule && (n>rule.max || n<rule.min))
    return {reason:'length' as const,answer:'正文和核算结果合并后不符合篇幅要求。请调整篇幅后继续。'}
  return {answer}
}
