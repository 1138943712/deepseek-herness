import { decimal, scale } from './task-data-decimal.ts'
import { fixedItems, requirements, unquoted } from './team-budget.ts'
import { budgetScope, scopeConflict } from './team-budget-scope.ts'

const categories=['活动物料','宣传印刷','饮用水','场地布置','设备租赁','交通补贴','标识制作','清洁用品']
const cent=scale/100n

// 自拟开支是分配建议，不是商家报价。金额向下取整到分，除不尽的尾差保留在结余。
function proposal(source:string,ceiling:bigint,count:number,scope:ReturnType<typeof budgetScope>) {
  if(!Number.isInteger(count) || count<1 || count>categories.length ||
    !/拟|设计|制定|安排|分配|方案|列出|给出|规划|建议|编制/u.test(source) ||
    /已定|已知|固定|报价|实际|原[有定]|报销|花完|用完|用尽|不得自拟|不得虚构|不能自拟|待定/u.test(source)) return
  if(!scope.labels && (scope.forbidden.length || /仅限|指定|必须含|必须包括|分别为|包括|包含.{0,15}、|场地免费|免费提供/u.test(source))) return
  const labels=scope.labels??categories.slice(0,count)
  if(labels.length!==count) return
  const target=ceiling*9n/10n/cent
  const share=target/BigInt(count)
  if(!share) return
  return labels.map((label,i)=>({label,value:(share+(BigInt(i)<target%BigInt(count)?1n:0n))*cent}))
}

/** 只接受明确上限和完整分项，或明确要求自拟若干笔；对外金额一律使用十进制元字符串。 */
export function computeBudget(question:string) {
  const source=unquoted(question)
  const {ceiling,expected}=requirements(source)
  if(ceiling===undefined || /[×*/%=]|每[份件位人张][^,;。]{0,12}[元¥]|人均|单价|折扣|打折|满减|另计|税率|分摊|浮动|区间|去年|上次|往年|[万亿]元|[费款价](?:待定|不明|未知)/u.test(source)) return
  const scope=budgetScope(source)
  if(scope.uncertain) return
  const fixed=fixedItems(source,ceiling)
  if(!fixed) return
  const count=expected??scope.labels?.length
  const items=fixed.length?fixed:count?proposal(source,ceiling,count,scope):undefined
  if(!items?.length || items.length>8 || expected!==undefined && items.length!==expected) return
  if(scopeConflict(scope,items.map(item=>item.label))) return
  const total=items.reduce((sum,item)=>sum+item.value,0n)
  const balance=ceiling-total
  return {suggested:!fixed.length,items:items.map(item=>({label:item.label,amount:decimal(item.value)})),
    total:decimal(total),ceiling:decimal(ceiling),balance:decimal(balance),feasible:balance>=0n}
}

export type Budget=NonNullable<ReturnType<typeof computeBudget>>

export function budgetBlock(budget:Budget) {
  const details=budget.items.map(item=>item.label+item.amount+'元').join('、')
  const result=budget.feasible?'结余'+budget.balance+'元':'超支'+budget.balance.slice(1)+'元，原分项不变则无法满足预算上限'
  return (budget.suggested?'建议开支':'已列开支')+'：'+details+'，合计'+budget.total+'元。预算上限'+budget.ceiling+'元，'+result+'。'
}
