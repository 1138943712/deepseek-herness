import { autoBriefRoute } from './team-route.ts'
import type { Clarification } from '../../packages/contracts/run-control.ts'

const digits='[0-9零〇一二两三四五六七八九十百千万]+'
const amount=digits+'(?:\\.\\d+[千万]?)?'
// 同一句中的标签、数值和单位只算一项。“1000人民币”是金额，“20个人”是人数。
const attendees=new RegExp(digits+'(?:个?(?:人(?!民币|次)|员工|同事|成员)|名|位)|'+
  '(?:人数|员工)(?:为|是|共|:|=)?'+digits+'(?=$|[,;。!])','gu')
const funds=new RegExp('(?:¥|人民币|RMB|CNY)'+amount+'|'+amount+'(?:元|块|人民币|RMB|CNY)|'+
  '(?:预算|经费|总费用)(?:上限|总额)?(?:为|是|约|共|不超过|控制在|:|=)?'+amount+'(?=$|以内|[,;。!])','giu')
const alternatives=new RegExp(digits+'(?:和|或|或者|、|/|到|至)'+digits+'(?:个?人|位|名|元|块)','u')

function ambiguousTotals(text:string) {
  // 组员数、岗位数、容量和单价均不能代替整场活动的总量。
  if(/(?:单|每)[组队桌场批车]|组内人数|[人名位](?:一|1|为一)[组队桌场批车]|容纳|容量|人的?(?:会议室|场地|包间)|第[一二三四五六七八九十\d]+[名位]/u.test(text) ||
    /[人名位](?:负责|主持|讲师|教练|司机|志愿者|工作人员)|(?:主持人|讲师|教练|司机|志愿者|工作人员)[:为共]?[零一二两三四五六七八九十\d]/u.test(text)) return true
  if(/人均|每人|每位|人次|单价|\/[人名位组桌]|[美欧港日澳加新]元|英镑|外币|[$€£]|USD|EUR|HKD/iu.test(text) ||
    /(?:餐费|场地费|租金|车费)(?:为|是|:)?[¥零一二两三四五六七八九十\d]/u.test(text)) return true
  return /区间|[~–—]|[到至-]\d/u.test(text) || alternatives.test(text)
}

function skipsClarification(text:string) {
  if(/[‘’'《》]|原句|(?:有人|同事|客户|老板|他|她)说|请教|怎么|如何|怎样|哪些|点评|评审|标题/u.test(text) ||
    /(?:请|帮我)(?:检查|优化|修改|审核)|模板|参考|通用|范例|范文|框架|思路/u.test(text)) return true
  return /假设|自行|自定|自己决定|估算|暂不|待定|不限|不限制|不用|无需|不需要|不考虑|不涉及|大概|左右/u.test(text) ||
    /(?:不(?:要|想|愿意?|方便|能|必)?|拒绝|别|勿)(?:再|继续)?(?:向我|被)?(?:追问|提问|询问|问|提供|补充|说明)/u.test(text)
}

/** 仅向明确委托的团建方案追问。模板、假设、历史材料和另有口径的输入不能套用默认字段。 */
export function missingInputs(raw:string):470|480|490|undefined {
  const normalized=raw.normalize('NFKC').trim()
  if(normalized.length>160 || !/团建|团队建设活动|公司年会/u.test(normalized) ||
    !/方案|计划|策划|安排/u.test(normalized) || !/请|帮|给|拟|写|制定|做|策划|安排/u.test(normalized)) return
  const text=normalized.replace(/\s/gu,'').replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu,'')
  if(skipsClarification(text) || ambiguousTotals(text) || !autoBriefRoute(raw)) return
  const people=text.match(attendees)?.length??0
  const budget=text.match(funds)?.length??0
  if(people>1 || budget>1) return
  if(!people && /人数|几人|多少人|员工\d/u.test(text) || !budget && /预算|经费|费用|花费|¥|人民币|RMB|CNY/iu.test(text)) return
  return people ? budget ? undefined : 480 : budget ? 470 : 490
}

export function withInputs(text:string,answer:Clarification) {
  const details=[answer.people && '参与人数'+answer.people+'人',answer.amount && '总预算'+answer.amount+'元'].filter(Boolean)
  return text.trim().replace(/[，,。！!]+$/u,'')+'，'+details.join('，')+'。'
}
