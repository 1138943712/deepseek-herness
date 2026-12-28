import { amount } from './task-data-decimal.ts'
import { parseScalar } from './task-input-rows.ts'

const integer=String.raw`(?:\d{1,18}|[零一二三四五六七八九十百千两]{1,8})`
const numeral=String.raw`(?:\d{1,18}(?:\.\d{1,8})?|[零一二三四五六七八九十百千两]{1,8})`
const digit='[0-9零一二三四五六七八九两]'
export const currency=new RegExp('(?<![.0-9-])(?:('+numeral+')元|¥('+numeral+')(?:元)?)'+
  '(?:('+digit+')角)?(?:零?('+digit+')分(?!钟|组|场))?|(?<![.0-9-])('+digit+')角(?:('+digit+')分)?','gu')

function visible(text:string) {
  return text.replace(/\p{Cf}/gu,'').replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gmu,'')
    .replace(/^\s*(?:```|~~~).*$/gmu,'').replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/gmu,'')
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/gu,'$1').replace(/[*_`]|~~/gu,'')
}

function compact(text:string) {
  return text.normalize('NFKC').replace(/[ \t\r]/gu,'').replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu,'')
    .replace(/[壹贰叁肆伍陆柒捌玖拾佰仟圆]/gu,c=>'一二三四五六七八九十百千元'['壹贰叁肆伍陆柒捌玖拾佰仟圆'.indexOf(c)])
}

export function unquoted(question:string) {
  return compact(visible(question).replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,''))
}

/** 标点、汉字、数字各计一。纯排版、链接目标和表格框线不计。 */
export function visibleLength(answer:string) {
  return Array.from(visible(answer).replace(/[\s|]/gu,'')).length
}

const range=new RegExp('('+integer+')字?(?:至|到|[-~–—])('+integer+')字','u')
const single=new RegExp('('+integer+')(?:个汉?)?字(?!体|幕|符号|节|典)','gu')

/** 只识别原话对整份答复的约束。约数允许上下 20%，单侧下限沿用网关最长 12000 字。 */
export function lengthRule(question:string):{min:number;max:number}|undefined {
  let min=0,max=12000
  for(const clause of unquoted(question).split(/[,;。!?\n]/u)) {
    if(!clause.includes('字') || /不要限制|不要求|无需|不限|无须|标题|每(?:段|句|项)|节选|摘录|原文|引用/u.test(clause)) continue
    const span=range.exec(clause)
    if(span) {
      const lo=Number(parseScalar(span[1])?.quantity),hi=Number(parseScalar(span[2])?.quantity)
      if(hi>=lo) {min=Math.max(min,lo);max=Math.min(max,hi)}
      continue
    }
    for(const match of clause.matchAll(single)) {
      const n=Number(parseScalar(match[1])?.quantity)
      const prefix=clause.slice(0,match.index)
      const suffix=clause.slice(match.index+match[0].length)
      if(!Number.isSafeInteger(n) || !n || /^的(?:文稿|诗歌|文章|原稿|原文|材料)/u.test(suffix) && /选|读|摘|引用/u.test(prefix)) continue
      if(/(?:至少|不少于|不得少于|不低于|最少|不小于)(?:写|写满)?$/u.test(prefix) || /^以上/u.test(suffix))
        min=Math.max(min,n)
      else if(/(?:不得超过|不能超过|不要超过|不超过?|最多|至多|不多于|上限为?|限)(?:写)?$/u.test(prefix) || /^(?:以内|以下|内)/u.test(suffix))
        max=Math.min(max,n)
      else if(/(?:约|大概|大约|约为)$/u.test(prefix) || /^(?:左右|上下)/u.test(suffix)) {
        min=Math.max(min,Math.ceil(n*4/5))
        max=Math.min(max,Math.floor(n*6/5))
      } else if(/(?:正好|恰好|刚好|严格写|必须写满|字数为)$/u.test(prefix)) {
        min=Math.max(min,n)
        max=Math.min(max,n)
      }
    }
  }
  if(min>0 || max<12000) return {min,max}
}

// 人民币统一换成八位定点元。角分各只取一位，避免把“20分钟”拼进上一笔金额。
export function yuan(match:RegExpExecArray) {
  const [,units,symbol,jiao,fen,onlyJiao,onlyFen]=match
  const whole=parseScalar(units??symbol??'0')
  const tenths=parseScalar(jiao??onlyJiao??'0')
  const cents=parseScalar(fen??onlyFen??'0')
  if(!whole || !tenths || !cents) return
  return amount(whole.quantity)+amount(tenths.quantity)/10n+amount(cents.quantity)/100n
}

export function requirements(source:string) {
  const itemCount=new RegExp('('+integer+')(?:项|笔)(?:具体|预算)?(?:开支|支出|费用|花费|成本|预算|明细)','u')
  const pieces=source.split(/[,;。!?\n]/u)
  let ceiling:bigint|undefined
  for(const piece of pieces) {
    if(/去年|上次|往年|原有|人均|每人|单项|不设|不限|至少|不低于/u.test(piece)) continue
    const money=Array.from(piece.matchAll(currency))[0]
    if(!money) continue
    const before=piece.slice(0,money.index)
    if(/(?:预算|经费|总支出|总开支|总费用|总成本)(?:总额|上限|限额)?(?:最多|至多|不得高于|不高于|不得超[过出]?|不超[过出]?|不能超过|控制在|限制在|限)?(?:为|是|:)?(?:人民币)?$/u.test(before)) {
      ceiling=yuan(money)
      break
    }
  }
  const items=itemCount.exec(pieces.filter(piece=>!/不必|无需|不要|不要求|不用|不得列/u.test(piece)).join(','))
  const expected=items ? Number(parseScalar(items[1])?.quantity) : undefined
  const requireTotal=!!expected && /合计|总计|总额|总和|汇总|总价/u.test(source)
  return {ceiling,expected,requireTotal}
}

// 金额列标题明确“元”时才为裸数字补单位，数量和单价不作为独立开支。
function budgetLines(text:string) {
  let column=-1
  return text.split('\n').map(line=>{
    if(!line) return ''
    if(!line.includes('|')) {column=-1;return line}
    const cells=line.replace(/^\||\|$/gu,'').split('|')
    const index=cells.findLastIndex(v=>/^(?:金额|开支|费用|小计|合价|总价|合计|预算)\(元\)$/u.test(v))
    if(index>=0) {column=index;return ''}
    if(column<0) return cells.join(':')
    const value=cells[column]
    if(!value) return ''
    return cells[0]+':'+value+(/^[0-9.]+$/u.test(value)?'元':'')
  })
}

const totalLabel=/(?:合计|总计|总额|总和|总价|共计|共花费?|共|总(?:支出|成本|预算开支|开支|花费|费用|计金额)|汇总|加总)[为是:=]{0,2}(?:大?约为?)?(?:人民币)?$/u
const exclude=/原价|余额|剩|余款|结余|尚余|节省|节约|差额|不足|超支|超出|人均|每[份人位件]|单价|未用|可选|备用方案|不超|未超|符合|[<>≤≥]|上限|限额|低于|高于|不含|预算[少多]/u

function charges(answer:string) {
  const items:bigint[]=[],totals:bigint[]=[],budgets:bigint[]=[]
  let alternate=false
  for(const line of budgetLines(answer)) {
    for(const sentence of line.split(/[。;!?]/u)) {
      let conditional=false
      for(const clause of sentence.split(/[,、]/u)) {
        if(/^(?:备选方案|备用方案|替代方案|备选:)/u.test(clause)) alternate=true
        if(/^(?:若|如果|假如|如需|如改|如更换|假设)/u.test(clause)) conditional=true
        if(/^(?:主方案|首选|原方案)/u.test(clause)) alternate=false
        if(alternate || conditional) continue
        let start=0
        for(const match of clause.matchAll(currency)) {
          const label=clause.slice(start,match.index)
          start=match.index+match[0].length
          const after=clause.slice(start)
          const value=yuan(match)
          // 单价和预算上限是说明信息，带等号的分项仅取乘积，合计式仅取等号右侧。
          if(value===undefined || exclude.test(label) || /^(?:\/|每|×|乘|预算|上限|限额)/u.test(after) ||
            after.startsWith('=') && !clause.includes('+') ||
            /[×*]$/u.test(label)) continue
          const total=totalLabel.test(label.replace(/[0-9.+*=×]{1,128}=$/u,'='))
          if(total || label==='=' && clause.includes('+')) totals.push(value)
          else if(/^(?:计划|本次|活动|本次活动|总|整体)?(?:预算|经费)(?:为|是|:)?$/u.test(label)) budgets.push(value)
          else items.push(value)
        }
      }
    }
  }
  return {items,totals,budgets}
}

/** 仅核对本轮原话和待交付稿，不读取历史或调用工具。问题码不携带原文或金额。 */
export function budgetIssues(question:string,answer:string):string[] {
  const source=unquoted(question)
  const issues:string[]=[]
  const {ceiling,expected,requireTotal}=requirements(source)
  if(ceiling!==undefined || expected) {
    const {items,totals,budgets}=charges(compact(visible(answer)))
    const sum=items.reduce((acc,v)=>acc+v,0n)
    if(items.length && (!expected || items.length===expected) && totals.some(value=>value!==sum))
      issues.push('budget_mismatch')
    if(ceiling!==undefined && (sum>ceiling || [...totals,...budgets].some(value=>value>ceiling)))
      issues.push('budget_limit')
    if(expected && (items.length!==expected || requireTotal && !totals.length)) issues.push('budget_items')
  }
  const rule=lengthRule(question)
  if(rule) {
    const n=visibleLength(answer)
    if(n<rule.min || n>rule.max) issues.push('length_limit')
  }
  return issues
}
