import { parseScalar } from './task-input-rows.ts'
import { decimal } from './task-data-decimal.ts'
import { currency,yuan } from './team-budget.ts'

const formal='壹贰叁肆伍陆柒捌玖拾佰仟圆'
const ordinary='一二三四五六七八九十百千元'
const money=new RegExp(currency.source,'u')
export const venueLabels=['场地费','场租费','场租']
const digits='零一二三四五六七八九'

/** 仅统一带数量单位的无歧义写法。保留一百二、混用数字、未知货币供上层拒绝。 */
export function normalizedUnits(raw:string) {
  return raw.normalize('NFKC')
    .replace(/[壹贰叁肆伍陆柒捌玖拾佰仟圆]/gu,c=>ordinary[formal.indexOf(c)])
    .replace(/块钱|元整/gu,'元')
    .replace(/人民币(?=[¥\d零一二三四五六七八九十百千两])/gu,'')
    .replace(/(?<![\d.])([零一二三四五六七八九十百千两]{1,8})(?:点([零一二三四五六七八九]{1,2}))?(?=人(?!民)|位|名|元)/gu,
      (raw,whole:string,fraction?:string)=>{
        const n=parseScalar(whole)
        if(!n) return raw
        return n.quantity+(fraction?'.'+[...fraction].map(c=>digits.indexOf(c)).join(''):'')
      })
    .replace(currency,(raw:string)=>{
      // 不把“1.2元3角”之类两种小数写法相加。
      if(raw.includes('.') && /角|分/u.test(raw)) return raw
      const match=money.exec(raw)
      const value=match && yuan(match)
      return value===undefined || value===null?raw:decimal(value)+'元'
    })
}
