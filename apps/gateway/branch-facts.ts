import type { Proof } from './branch-proof.ts'
import { normalizedUnits,venueLabels } from './branch-scalar.ts'
import { parseScalar } from './task-input-rows.ts'

const fields={people:'参与人数',budget:'总预算',total:'合计',balance:'结余',deficit:'超支额',price:'单价',
  subtotal:'分项小计',limit:'调整上限',direction:'预算结论',unknown:'未核实金额',result:'算式结果'}
type Field=keyof typeof fields
type Source='source'|'tool'
type Expense=Extract<Proof,{kind:'expense'}>
interface Fact {field:Field;origin:Source;value:string;unit:'人'|'元';item?:number}
/** 只在当前请求中对照。问题码不含金额、草稿、工具标识或员工输入。 */
export interface FactIssue {field:Field;origin:Source;item?:number}
export function factTitle(issue:FactIssue) {
  return (issue.origin==='source'?'原话':'核算结果')+'中的'+(issue.item?'第'+issue.item+'项':'')+fields[issue.field]
}

export function expenseFacts(proof:Expense) {
  const facts:Fact[]=[
    {field:'budget',origin:'source',value:proof.budget,unit:'元'},
    {field:'total',origin:'tool',value:proof.total,unit:'元'},
    {field:proof.balance.startsWith('-')?'deficit':'balance',origin:'tool',value:proof.balance.replace(/^-/u,''),unit:'元'},
  ]
  if(proof.people) facts.push({field:'people',origin:'source',value:String(proof.people),unit:'人'})
  for(const [index,line] of proof.items.entries()) {
    const item=index+1
    facts.push({item,field:'price',origin:'source',value:line.price,unit:'元'},
      {item,field:'subtotal',origin:'tool',value:line.subtotal,unit:'元'})
    if(proof.adjustment?.label===line.label)
      facts.push({item,field:'limit',origin:'tool',value:proof.adjustment.maxPrice,unit:'元'})
  }
  return facts
}

const person=/(?:每人|人均|每个|每名|每位|单人)/u
const changed=/(?:(?:额外|另行?|新增)(?:支付|收取|付|收)?|增加|减少|调低|下调|上调|追加|调整|改变|超|超过|超出|低于|高于|不等于|不是|并非|非|负|[-+=.])$/u
const moneyFields:[Field,RegExp][]=[
  ['balance',/(?:结余|余额|节余|尚余|剩余|剩余预算|剩余经费)$/u],
  ['deficit',/(?:超支了?|缺口)$/u],
  ['budget',/(?:总预算|总经费|预算|经费)(?:上限|总额)?$/u],
  ['total',/(?:总费用|总支出|总开支|总花费|总开销|实际支出|合计|总计)$/u],
]
const unknown:FactIssue={field:'unknown',origin:'tool'}

// 差额必须有明确比较方向。只认可总体支出与预算的比较，不借结余为其他项目背书。
const spending=/^(?:本次|当前|现有)?(?:实际|预计)?(?:总?(?:费用|开支|支出|花费|开销)|合计|总计)?$/u
const difference=/(?:(低于|少于|高于|超出|超过)了?(?:总)?(?:预算|经费)|(?:比|较)(?:总)?(?:预算|经费)(少|低|多|高)了?)$/u

// “按 38 元/人的餐费”必须同时给出人均单位和本轮的分项名，不能只凭数字相同匹配。
function trailingItem(proof:Expense,left:string,right:string) {
  const prefix=left.replace(/(?:每人|每位|人均)$/u,'').replace(/(?:按|以)$/u,'')
  if(prefix && (prefix===left || changed.test(prefix) || /费|支出|预算|单价|上限|调整/u.test(prefix))) return
  const label=right.replace(/^的/u,'')
  return proof.items.find(line=>label.startsWith(line.label))?.label
}

function monetaryClaim(proof:Expense,before:string,after:string):FactIssue {
  const left=before.replace(/(?:为|是|:|共计|共|约|\()+$/u,'')
  const suffix=/^(?:\/人|每人|一人|一位)/u.exec(after)?.[0]
  const each=person.test(left) || !!suffix
  if(/每份|每组|每项|单项/u.test(left) || /^(?:\/(?!人)|每(?!人)|一份|一个|[+×÷=]|角|分(?!钟|组)|人民币)/u.test(after) ||
    suffix && /^(?:次|天|日|\/|[+×÷=])/u.test(after.slice(suffix.length))) return unknown
  const trailing=each?trailingItem(proof,left,after.slice(suffix?.length??0)):undefined
  if(!trailing && suffix && /^的[\p{Script=Han}]{0,5}费/u.test(after.slice(suffix.length))) return unknown
  const base=trailing??left.replace(/按$/u,'').replace(/(?:合计|小计|总计|开支|单价|按?每人|按?每位|按?人均|最多|上限|标准)$/u,'')
  const lines=proof.items.flatMap((line,i)=>base.endsWith(line.label)?[i]:[])
  if(!lines.length && venueLabels.some(label=>base.endsWith(label)))
    proof.items.forEach((line,i)=>{if(venueLabels.includes(line.label)) lines.push(i)})
  if(lines.length) {
    const line=proof.items[lines[0]]
    const item=lines[0]+1
    const name=venueLabels.includes(line.label)?venueLabels.find(label=>base.endsWith(label)):line.label
    const prefix=base.slice(0,-(name?.length??0)).replace(/(?:每人|每位|人均|单人)$/u,'')
    if(lines.length!==1 || changed.test(prefix) || line.label==='餐费' && /[早午晚夜聚加]$/u.test(prefix) ||
      each && (line.count===1 && proof.people!==1 || /合计|总计|小计|开支|共计/u.test(before))) return unknown
    if(/最多|上限/u.test(left)) return each?{field:'limit',origin:'tool',item}:unknown
    return each || left.endsWith('单价')?{field:'price',origin:'source',item}:{field:'subtotal',origin:'tool',item}
  }
  if(each) return unknown
  const compare=difference.exec(left)
  if(compare) return spending.test(left.slice(0,compare.index))?
    {field:/^(?:少|低)/u.test(compare[1]??compare[2])?'balance':'deficit',origin:'tool'}:unknown
  if(left.length>3 && left.endsWith('控制在') && /^[以之]?内/u.test(after))
    return spending.test(left.slice(0,-3))?{field:'budget',origin:'source'}:unknown
  for(const [field,pattern] of moneyFields) {
    const label=pattern.exec(left)
    if(!label) continue
    const prefix=left.slice(0,label.index)
    if(changed.test(prefix) || field==='total' && /费$/u.test(prefix) && !prefix.endsWith('活动费')) return unknown
    return {field,origin:field==='budget'?'source':'tool'}
  }
  if(/^(?:的)?(?:总预算|预算|经费)/u.test(after) && (!left || /(?:在|按|以|依据|根据|[不未]超过|控制在)$/u.test(left)))
    return {field:'budget',origin:'source'}
  return unknown
}

function attendance(part:string) {
  return [...part.matchAll(/(\d+(?:\.\d+)?)(?:人(?!民|次)|名|位)/gu)].filter(match=>{
    const left=part.slice(0,match.index)
    const right=part.slice(match.index+match[0].length)
    if(/(?:志愿者|值守|工作人员|每组|每桌|每批|每场|每轮|座位|容量|主持人|讲师).{0,6}$/u.test(left) ||
      /^(?:志愿者|工作人员|值守|负责|主持|讲师)/u.test(right)) return false
    return /(?:人数|实到|到场|参与者|参加者|读者|会员|共计|总计|共|全体|全部|按)(?:为|是|:|改为|按|共|一共|共计|预计|约|约为)?$/u.test(left) ||
      /^(?:参加|参与|入场|出席|到场|读者|会员|观众|签到|报名)/u.test(right)
  })
}

function wrongDirection(part:string,balance:string) {
  const statement=part.split(/如果|假如|若|一旦|假设|建议|务必|争取|尽量|避免|力求|(?:不足|超支|超出预算)时/u)[0]
  const exact=/(?:预算|经费)(?:已|刚好|恰好|正好|刚刚)?(?:用完|用尽|耗尽)|(?:费用|开支|支出)(?:刚好|正好|恰好)?等于(?:总)?(?:预算|经费)/u
  if(exact.test(statement) && balance!=='0') return true
  // 先处理否定词，防止把“未超过总预算”认成超支，或把“无法控制在预算内”认成达标。
  const noSurplus=/(?:没有|无)结余/gu
  if(!balance.startsWith('-') && balance!=='0' && noSurplus.test(statement)) return true
  const text=statement.replace(noSurplus,'#')
    .replace(/([不未]超过)\d+(?:\.\d+)?元的?(?=总?预算|经费)/gu,'$1')
    .replace(/控制在\d+(?:\.\d+)?元(?:的)?(?:总?预算)?(?=[以之]?内)/gu,'控制在预算')
    .replace(/(?:无法|不能|未能|未|不)(?:控制)?在(?:总)?(?:预算|经费)(?:范围)?[以之]?内/gu,'超支')
  const within=/(?:未|没|无|不)(?:有|会|发生)?(?:超支|(?:超[出过]?了?|高于)(?:总)?(?:预算|经费))|(?:满足|符合)(?:总)?预算|(?:总)?(?:预算|经费)(?:范围)?[以之]?内/gu
  const enough=/(?:预算|经费)(?:已|已经|仍|还|完全)?(?:充足|足够|足以|结余)/u
  const surplus=/有余(?!力)|有结余|盈余|(?:低于|少于)(?:总)?(?:预算|经费)|(?:比|较)(?:总)?(?:预算|经费)[少低]|(?:预算|经费)高于(?:总|实际)?(?:费用|支出|开支)/u
  const over=/超支|超额|超(?:出|过)?了?(?:总)?(?:预算|经费)|(?:预算|经费)(?:已|存在|有)?(?:不足|缺口)|高于(?:总)?(?:预算|经费)|(?:比|较)(?:总)?(?:预算|经费)[多高]|(?:预算|经费)低于(?:总|实际)?(?:费用|支出|开支)/u
  const rest=text.replace(within,'#')
  if(balance.startsWith('-')) return rest!==text || enough.test(rest) || surplus.test(rest)
  return over.test(rest) || balance==='0' && surplus.test(rest)
}

function expressionMismatch(proof:Extract<Proof,{kind:'expression'}>,draft:string) {
  const normalize=(s:string)=>s.normalize('NFKC').replace(/[\s_`\p{Cf}]/gu,'').replaceAll('×','*').replaceAll('÷','/')
  const wrong=(value?:string)=>!value || parseScalar(value)?.quantity!==proof.value
  const text=normalize(draft)
  return text.split(normalize(proof.expression)).slice(1).some(value=>/^[=≈]/u.test(value) &&
    wrong(value.match(/^[=≈]([-+]?\d+(?:\.\d+)?)/u)?.[1])) ||
    [...text.replaceAll('*','').matchAll(/(?:结果|答案|得数)[为是:=约]*([+-]?\d+(?:\.\d+)?|[零一二三四五六七八九十百千两]+)/gu)]
      .some(m=>wrong(m[1]))
}

/** 每个金额按字段、单位、分项分别核对；既不以“数字曾出现”放行，也不对正确的复述二次加总。 */
export function factIssue(proof:Proof,draft:string):FactIssue|undefined {
  if(proof.kind==='expression') return expressionMismatch(proof,draft)?{field:'result',origin:'tool'}:undefined
  const facts=expenseFacts(proof)
  const text=normalizedUnits(draft.replace(/[ \t*_`\p{Cf}]/gu,'').replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu,''))
  for(const part of text.split(/[,。;!?\r\n、]/u)) {
    const count=facts.find(f=>f.field==='people')
    if(count && attendance(part).some(m=>m[1]!==count.value)) return {field:'people',origin:'source'}
    let start=0
    for(const match of part.matchAll(/(\d+(?:\.\d+)?)元/gu)) {
      // 同一短句可含多笔费用。上一笔的“每人”不参与下一笔的计量判断。
      const before=part.slice(start,match.index)
      start=match.index+match[0].length
      const issue=monetaryClaim(proof,before,part.slice(start))
      const expected=facts.find(f=>f.field===issue.field && f.item===issue.item)
      if(!expected || expected.value!==match[1]) return issue
    }
    const rest=part.replace(/\d+(?:\.\d+)?元/gu,'#')
    if(/[¥$€£]|美元|欧元|港币|(?:USD|EUR|HKD)\d|[\d一二三四五六七八九十百千万零两](?:元|块钱|角钱?|分钱)|(?:预算|合计|总费用|支出|结余|余额|超支|经费)[为是:=约]*\d+(?![\d人位名])/iu.test(rest)) return unknown
    if(wrongDirection(part,proof.balance)) return {field:'direction',origin:'tool'}
  }
}
