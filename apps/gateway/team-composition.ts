import { visibleLength } from './team-budget.ts'
import { scheduleExample } from './team-example.ts'
import { numericFeedback, writingGuidance } from './team-numbers.ts'
import { structuredPlan, renderStructured } from './team-structured.ts'

/** 各角色只从同一份本轮原话重算，核算字段不进入系统消息或断点。 */
export function composition(question:string,draft?:string,preliminary=false) {
  const plan=structuredPlan(question)
  if(!plan) return {
    guidance:preliminary?'':writingGuidance(question),
    material:{...scheduleExample(question),...draft===undefined?{}:numericFeedback(question,draft)},
  }
  const guidance=[
    '交付稿由导语和已核算的 facts 组成。facts 会自动附在文末。只撰写导语，保留原名。导语严格遵守 bodyRange 的篇幅，目标 bodyTarget 字，标点计入，空白不计。不得列标题、编号、数字、数量词或复述结论。',
    plan.budget?'分项金额和合计全在 facts。导语具体写主题、活动流程和风险应对，勿写钱或添加采购项目。':'',
    plan.schedule?'排班和可行性全在 facts。导语只说明签到、引导、交流办法与取舍，不写场次、时间、人数、结论或改变条件的建议。不足时指出瓶颈就已回答问题。':'',
  ].filter(Boolean).join('')
  const {bodyMin,bodyMax,block:facts}=plan
  const bodyTarget=bodyMin?Math.round((bodyMin+bodyMax)/2):Math.min(bodyMax,120)
  const bodyRange=[bodyMin,bodyMax]
  const localCheck:string[]=[]
  if(draft!==undefined && !renderStructured(question,draft)) {
    const n=visibleLength(draft)
    if(n<bodyMin || n>bodyMax) localCheck.push('当前正文'+n+'字，正文单独应在'+bodyMin+'至'+bodyMax+'字之间')
    else localCheck.push('请重写纯文字段落，保留原名，去掉所有数值、数量词和重复结论。合计及其他核算内容只保留在 facts。')
  }
  return {guidance,material:{facts,bodyTarget,bodyRange,...localCheck.length?{localCheck}:{}}}
}
