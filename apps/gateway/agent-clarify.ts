import { autoBriefRoute } from './team-route.ts'
import type { Clarification } from '../../packages/contracts/run-control.ts'

/** 仅向明确委托的团建方案追问。模板、假设、历史材料和另有口径的输入不能套用默认字段。 */
export function missingInputs(raw:string):470|480|490|undefined {
  const text=raw.normalize('NFKC').trim()
  if(text.length>160 || !/团建|团队建设活动|公司年会/u.test(text) ||
    !/方案|计划|策划|安排/u.test(text) || !/请|帮|给|拟|写|制定|做|策划|安排/u.test(text) ||
    /模板|参考|通用|假设|自行|自定|估算|暂不|待定|不限|不限制|不用|无需|不需要|不考虑|不涉及|不要问|大概|左右|人均|每人|每位|人次|区间|美元|外币|[~～]|[到至-]\d/u.test(text) ||
    !autoBriefRoute(raw)) return
  const people=/[\d零一二两三四五六七八九十百千万]+\s*(?:人|名|位)/u.test(text)
  const budget=/[\d零一二两三四五六七八九十百千万]\s*(?:元|块)|(?:预算|经费)[为是约共不超过上限:数额]*\s*[\d一二两三四五六七八九十]/u.test(text)
  if(!people && /人数|几人|多少人|员工\d/u.test(text) || !budget && /预算|经费|费用|花费|¥/u.test(text)) return
  return people ? budget ? undefined : 480 : budget ? 470 : 490
}

export function withInputs(text:string,answer:Clarification) {
  const details=[answer.people && '参与人数'+answer.people+'人',answer.amount && '总预算'+answer.amount+'元'].filter(Boolean)
  return text.trim().replace(/[，,。！!]+$/u,'')+'，'+details.join('，')+'。'
}
