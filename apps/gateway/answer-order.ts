import { priorTaskData } from '../../packages/contracts/memory-rules.ts'

/** 对单一单位的数字清单，先核对原数量，再核对答复中的先后顺序。绝不从模型推导缺失的原始数据。 */
export function checkOrder(text:string,answer:string,rule:string,material?:string) {
  const first=rule.startsWith('清单先给汇总')
  if(!first && !rule.startsWith('清单先列明细')) return {answer,used:false}
  const rows=(material??priorTaskData(text)).split('，').map(part=>
    /^([\p{Script=Han}a-zA-Z][\p{Script=Han}a-zA-Z_-]*)\s*(?:[:=×]|有|共)?\s*(\d{1,6})\s*(\p{Script=Han})$/u.exec(part))
  // 非数量型清单沿用网关已核实的本轮采用声明。
  if(rows.length<2 || rows.some(row=>!row)) return {answer,used:true}
  const units=new Set(rows.map(row=>row![3]))
  const labels=new Set(rows.map(row=>row![1]))
  if(units.size!==1 || labels.size!==rows.length) return {answer,used:false}
  if(/[负−-]\s*\d/u.test(answer)) return {answer,used:false}
  const total=rows.reduce((sum,row)=>sum+Number(row![2]),0)
  const unit=rows[0]![3]
  const normalized=(s:string)=>s.normalize('NFKC').replace(/[\s*#_`|:：，,、=（）()\-]/gu,'')
  const summary=String(total)+unit
  const details=rows.map(row=>normalized(row![1])+Number(row![2])+unit)
  const compact=normalized(answer)
  const indexes=details.map(value=>compact.indexOf(value))
  const matches=[...compact.matchAll(new RegExp('(?<![0-9.])'+summary,'gu'))]
  if(matches.length!==1 || indexes.includes(-1)) return {answer,used:false}
  const offset=matches[0].index
  if(first ? offset<Math.min(...indexes) : offset>Math.max(...indexes)) return {answer,used:true}

  // 只移动自成一行或一句的汇总。不拆表格、代码、公式或含条件的说明。
  if(/[|`]/u.test(answer)) return {answer,used:false}
  const parts=answer.trim().split(/(?<=[。！？；])\s*|\n+/u).map(line=>line.trim()).filter(Boolean)
  const label=/^(?:[-*#•\s]*)(?:共计?|总计|合计|汇总|总数|总量|总共|数量合计|总数量)/u
  const index=parts.findIndex(line=>label.test(line) && normalized(line).includes(summary))
  if(index===-1 || parts.length<2) return {answer,used:false}
  const line=parts[index]
  const plain=normalized(line).replace(/(?:订单|数量|总量|总数|共计?|总计|合计|汇总|总共|[。！；])/gu,'')
  if(plain!==summary && plain!==rows.length+'笔'+summary && plain!==summary+rows.length+'笔')
    return {answer,used:false}
  const remaining=parts.filter((_,i)=>i!==index)
  if(!details.every(value=>normalized(remaining.join('')).includes(value))) return {answer,used:false}
  if(!remaining.every(part=>details.some(value=>normalized(part).includes(value)) ||
    /^(?:订单)?明细[:：]?$/u.test(normalized(part)))) return {answer,used:false}
  return {answer:(first?[line,...remaining]:[...remaining,line]).join('\n'),used:true}
}
