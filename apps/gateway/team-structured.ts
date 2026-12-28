import { contradictsFacts, violatesFixedProcess } from './team-contradiction.ts'
import { budgetIssues, lengthRule, visibleLength } from './team-budget.ts'
import { briefConstraints, briefViolations } from './team-constraints.ts'
import { scheduleIssues } from './team-schedule.ts'
import { computeBudget, budgetBlock, type Budget } from './team-structured-budget.ts'
import { conditionalSchedule } from './team-conditional.ts'
import { computeSchedule, scheduleBlock, type Schedule } from './team-structured-schedule.ts'

export interface StructuredPlan {
  kind:'budget'|'schedule'|'combined'|'conditional'
  feasible:boolean|undefined
  budget?:Budget
  schedule?:Schedule
  block:string
  bodyMin:number
  bodyMax:number
}

/** 本轮原话是唯一数据源。混合题同时算清；仅明确的等容倍数关系可给条件式，其余不明确项交还常规流程。 */
export function structuredPlan(question:string):StructuredPlan|undefined {
  if(!question || question.length>4000) return
  const text=question.normalize('NFKC').replace(/\s/gu,'')
  const format=text.replace(/(?:不使用|不用|禁止|严禁|不得|不允许|不可|不要|请勿|无需|不需)(?:使用|输出|用|采用)?(?:Markdown)?(?:表格|表单|列表|代码块|表头|JSON)/giu,'')
  if(/表格|表头|以表|制表|做表|列表形式|JSON|CSV|代码块|只输出|只返回|一句话|逐字|分栏/iu.test(format)) return
  const money=/预算|经费|[一二三四五六七八两\d]+[笔项](?:费用|开支|支出)/u.test(text)
  const times=/排班|排期|错时|错峰|每[场轮批]|时刻表|时间表|分批|场次|换场|转场/u.test(text)
  const budget=money?computeBudget(question):undefined
  const schedule=times?computeSchedule(question):undefined
  if(times && !money && !schedule && !lengthRule(question)) {
    const block=conditionalSchedule(question)
    if(block) return {kind:'conditional',feasible:undefined,block,bodyMin:0,bodyMax:450}
  }
  if(money && !budget || times && !schedule || !budget && !schedule) return
  const block=[budget?budgetBlock(budget):'',schedule?scheduleBlock(schedule):''].filter(Boolean).join('\n')
  const length=visibleLength(block)
  const rule=lengthRule(question)
  const bodyMin=Math.max(0,(rule?.min??0)-length)
  const bodyMax=rule?Math.min(rule.max-length,12000-length):450
  if(bodyMax<bodyMin) return
  return {kind:budget && schedule?'combined':budget?'budget':'schedule',budget,schedule,
    feasible:budget?.feasible!==false && schedule?.feasible!==false,block,bodyMin,bodyMax}
}

// 模型仅补充执行和风险正文，禁止重报数值或以备选方案改变硬约束。冲突时拒绝整段，避免截句改意。
function prose(body:string,names:readonly string[],plan:StructuredPlan) {
  let text=body
  for(const name of names) text=text.replaceAll(name,'')
  text=text.normalize('NFKC').replace(/[\s\p{Cf}*_`]/gu,'')
  if(/[\p{N}¥$%|]|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]+(?:元|角|分[钟钱]|小时|名|位|人|场|批|轮|间|座|席|笔|项|点[整半]?|天)|^抱歉|我无法|无法提供|无法回答|请补充|已(?:完成|执行|支付|下单|扣款|提交)/u.test(text)) return false
  return !contradictsFacts(text,plan)
}

/** 服务端重建数字段并检查最终成稿。空串仅供纯核算；非空但无效的草稿不会被替换为成功。 */
export function renderStructured(question:string,body:string):string|undefined {
  const plan=structuredPlan(question)
  if(!plan || body.length>12000) return
  // 完整照抄且另起一段的核算块只展示一次。一个金额或时刻不同就按普通正文拒绝。
  if(body.endsWith('\n'+plan.block)) {
    body=body.slice(0,-plan.block.length).trimEnd()
    if(!body) return
  }
  const constraints=briefConstraints(question)
  const names=constraints.names
  if(names.some(name=>!/^[-·\p{L}\d ]{1,48}$/u.test(name))) return
  if(body && (!body.trim() || !prose(body,names,plan) || violatesFixedProcess(question,body))) return
  const missing=names.filter(name=>!body.includes(name))
  const answer=[missing.join('、'),body.trim(),plan.block].filter(Boolean).join('\n')
  if(answer.length>12000 || briefViolations(constraints,answer).length || scheduleIssues(question,answer).length) return
  if(budgetIssues(question,answer).some(code=>code!=='budget_limit' || plan.budget?.feasible!==false)) return
  return answer
}

/** 不能信任上一步或断点传来的结构体，连同正文按本轮原话重新核对。 */
export function matchesStructured(question:string,answer:string):boolean {
  const plan=structuredPlan(question)
  if(!plan || !answer.endsWith(plan.block)) return false
  return renderStructured(question,answer.slice(0,-plan.block.length).trimEnd())===answer
}
