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

const person=/(?:每人|人均|每个|每名|每位|每份|每组|单人|单项|每项)/u
const changed=/(?:额外|增加|新增|减少|调低|下调|上调|追加|另付|调整|改变|超|超过|超出|低于|高于|不等于|不是|并非|非|负|[-+=.])$/u
const moneyFields:[Field,RegExp][]=[
  ['balance',/(?:结余|余额|节余|尚余|剩余|剩余预算|剩余经费)$/u],
  ['deficit',/(?:超支|缺口|超出预算|超出总预算)$/u],
  ['budget',/(?:总预算|总经费|预算|经费)(?:上限|总额)?$/u],
  ['total',/(?:总费用|总支出|总开支|总花费|总开销|实际支出|合计|总计)$/u],
]
const unknown:FactIssue={field:'unknown',origin:'tool'}
function monetaryClaim(proof:Expense,before:string,after:string):FactIssue {
  const left=before.replace(/(?:为|是|:|共计|共|约)+$/u,'')
  const each=person.test(left) || /^(?:\/人|每人|一人|一位)/u.test(after)
  if(/^(?:\/(?!人)|每(?!人)|一份|一个|[+×÷=]|角|分(?!钟|组)|人民币)/u.test(after)) return unknown
  const base=left.replace(/(?:合计|小计|开支|单价|每人|每位|人均|最多|上限)$/u,'')
  const lines=proof.items.flatMap((line,i)=>base.endsWith(line.label)?[i]:[])
  if(!lines.length && venueLabels.some(label=>base.endsWith(label)))
    proof.items.forEach((line,i)=>{if(venueLabels.includes(line.label)) lines.push(i)})
  if(lines.length) {
    const line=proof.items[lines[0]]
    const item=lines[0]+1
    if(lines.length!==1 || changed.test(base.slice(0,-line.label.length)) ||
      each && (line.count===1 && proof.people!==1 || /合计|小计|开支/u.test(left))) return unknown
    if(/最多|上限/u.test(left)) return each?{field:'limit',origin:'tool',item}:unknown
    return each || left.endsWith('单价')?{field:'price',origin:'source',item}:{field:'subtotal',origin:'tool',item}
  }
  if(each) return unknown
  for(const [field,pattern] of moneyFields) {
    const label=pattern.exec(left)
    if(!label) continue
    const prefix=left.slice(0,label.index)
    if(changed.test(prefix) || field==='total' && /费$/u.test(prefix) && !prefix.endsWith('活动费')) return unknown
    return {field,origin:field==='budget'?'source':'tool'}
  }
  if(/^(?:的)?(?:总预算|预算|经费)/u.test(after) && (!left || /(?:在|按|以|依据|根据|不超过|控制在)$/u.test(left)))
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
  if(/(?:预算|经费)(?:已|刚好|恰好|正好|刚刚)?(?:用完|用尽|耗尽)|(?:费用|开支|支出)等于预算/u.test(statement))
    return balance!=='0'
  const within=/(?:未|没|无|不)(?:有|会|发生)?(?:超支|超出预算|超预算|超过预算)|(?:满足|符合)(?:总)?预算|(?:总)?预算(?:范围)?内/u
  const surplus=/(?:预算|经费)(?:已|已经|仍|还|完全)?(?:充足|有余|足够|足以|盈余|结余|有结余)|低于(?:总)?(?:预算|经费)/u
  const over=/超支|超额|超(?:出|过)?了?(?:总)?(?:预算|经费)|(?:预算|经费)(?:已|存在|有)?(?:不足|缺口)|高于(?:总)?(?:预算|经费)/u
  return balance.startsWith('-')?within.test(statement) || surplus.test(statement):
    over.test(statement.replace(new RegExp(within,'gu'),'')) || balance==='0' && /有余|有结余|低于预算/u.test(statement)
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
    for(const match of part.matchAll(/(\d+(?:\.\d+)?)元/gu)) {
      const issue=monetaryClaim(proof,part.slice(0,match.index),part.slice(match.index+match[0].length))
      const expected=facts.find(f=>f.field===issue.field && f.item===issue.item)
      if(!expected || expected.value!==match[1]) return issue
    }
    const rest=part.replace(/\d+(?:\.\d+)?元/gu,'#')
    if(/[¥$€£]|美元|欧元|港币|(?:USD|EUR|HKD)\d|[\d一二三四五六七八九十百千万零两](?:元|块钱|角钱?|分钱)|(?:预算|合计|总费用|支出|结余|余额|超支|经费)[为是:=约]*\d+(?![\d人位名])/iu.test(rest)) return unknown
    if(wrongDirection(part,proof.balance)) return {field:'direction',origin:'tool'}
  }
}
