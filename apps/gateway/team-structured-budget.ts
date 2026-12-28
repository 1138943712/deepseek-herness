import { decimal, scale } from './task-data-decimal.ts'
import { validLabel } from './task-input-rows.ts'
import { currency, requirements, unquoted, yuan } from './team-budget.ts'

const categories=['活动物料','宣传印刷','饮用水','场地布置','设备租赁','交通补贴','标识制作','清洁用品']
const cent=scale/100n
type Item={label:string;value:bigint}

// 仅接收独立分项，不能把未识别的单价、旧报价、条件金额等从预算中悄悄丢掉。
function fixedItems(source:string,ceiling:bigint) {
  const items:Item[]=[]
  let caps=0
  for(const part of source.split(/[,;。!?、\n+]|(?<=元)[及与和]/u)) {
    const matches=[...part.matchAll(currency)]
    if(!matches.length) {
      if(!part.includes(':') && /(?:\d+(?:\.\d+)?|[零一二三四五六七八九十百千两]+)$/u.test(part) ||
        /(?:费用?|价格|成本|金额)(?:待定|不明|未知)|[¥元角]/u.test(part) && /[-\d¥]/u.test(part)) return
      continue
    }
    if(matches.length!==1) return
    const [match]=matches
    const value=yuan(match)
    if(value===undefined) return
    if(requirements(part).ceiling!==undefined) {
      if(++caps>1 || value!==ceiling) return
      continue
    }
    const label=part.slice(0,match.index).replace(/:$/u,'').split(':').at(-1)
      ?.replace(/^(?:已知|其中|固定|已定|另有|另|含|包括|已确定|已给定|分别为)/u,'')
      .replace(/^(?:[一二三四五六七八1-8]项)?(?:开支|支出|费用|明细)(?:为|含|有|包括)/u,'')
      .replace(/(?:人民币|为|是|需|计|花费)$/u,'')
    if(!label || !validLabel(label) || !/^[\p{Script=Han}a-zA-Z]{1,16}$/u.test(label) ||
      /合计|总计|共计|预算|经费|总额|上限|结余|余款|备选|原价|去年|每|或者|若|如果|至少|最多|另计|不超|约为?|定金/u.test(label) ||
      !/^(?:整|不变|固定|不可调整|不得调整|不得更改)?$/u.test(part.slice(match.index+match[0].length)) ||
      items.some(item=>item.label===label)) return
    items.push({label,value})
  }
  if(caps===1) return items
}

// 自拟开支是分配建议，不是商家报价。金额向下取整到分，除不尽的尾差保留在结余。
function proposal(source:string,ceiling:bigint,count:number) {
  if(!Number.isInteger(count) || count<1 || count>categories.length ||
    !/拟|设计|制定|安排|分配|方案|列出|给出|规划|建议|编制/u.test(source) ||
    /已定|已知|固定|报价|实际|原[有定]|报销|花完|用完|用尽|不得自拟|不得虚构|不能自拟|待定|不含|不购买/u.test(source)) return
  const given=/(?:列出|安排|分配给|包含|包括|分为|用于|限于)([\p{Script=Han}、]{1,60}?)(?:这|共)?[一二三四五六七八1-8][项笔]/u.exec(source)?.[1]
  const labels=given ? given.split(/[、与和及]/u) : categories.slice(0,count)
  if(labels.length!==count || new Set(labels).size!==count || labels.some(s=>!validLabel(s) || s.length>12)) return
  if(!given && /仅限|指定|必须含|必须包括|分别为|包括|包含.{0,15}、|场地免费|免费提供/u.test(source)) return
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
  const fixed=fixedItems(source,ceiling)
  if(!fixed) return
  const items=fixed.length?fixed:expected?proposal(source,ceiling,expected):undefined
  if(!items?.length || items.length>8 || expected!==undefined && items.length!==expected) return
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
