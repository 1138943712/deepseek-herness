import type { TaskInput } from '../../packages/contracts/task-tools.ts'
import { TaskIssue } from './task-data-decimal.ts'
import { analyzeTask, name, quantityTable, share, type TaskData } from './task-data-report.ts'
import { validTask } from './task-data-rows.ts'

type Order='summary'|'details'
type Stats=TaskData['stats']

function totals(stats:Stats,onlyAverage:boolean) {
  function amount(item:Stats['totals'][number]) {
    const avg=item.average!==undefined?'平均'+(item.averageRounded?'约':'')+item.average+item.unit:''
    if(onlyAverage && avg) return avg
    return '合计'+item.quantity+item.unit+(avg?'，'+avg:'')
  }
  const summary=stats.totals.map(amount).join('，')
  const groups=stats.groups?.map(item=>item.group+' '+amount(item)).join('，')
  return [summary,groups].filter(Boolean).join('。\n')+'。'
}

function repeated(checks:TaskData['checks'],dedup:boolean,scoped:boolean) {
  if(!checks.length) return '未发现重复项。'
  const list=checks.map(row=>name(row)+(row.unit?'（'+row.unit+'）':'')+' 第'+row.positions.join('、')+'行').join('，')
  return (scoped?'筛选结果重复项为':'原始清单重复项为')+list+'。'+(dedup?'已去除完全相同的行。':'')
}

function details(data:TaskData) {
  if(data.options.table) return quantityTable(data)
  if(data.changes) return data.changes.map(row=>{
    const from=row.before===null?'缺项':row.before+row.unit
    const to=row.after===null?'缺项':row.after+row.unit
    return name(row)+' '+from+' → '+to+(row.delta===null?'（不计算差额）':'，差额'+row.delta+row.unit)
  }).join('\n')
  const lines=data.rows.map((row,index)=>{
    const percent=share(data,index)
    return name(row)+(/[\d.-]$/u.test(row.label)?' ':'')+row.quantity+row.unit+(percent?'（占比'+percent+'）':'')
  })
  return (lines.length<=4?lines.join('，'):lines.join('\n'))+'。'
}

function detailsFirst(data:TaskData,order?:Order) {
  return data.options.detailsFirst || !data.options.summaryFirst && order==='details'
}

function report(data:TaskData,order?:Order) {
  const {options,stats,checks,other}=data
  if(options.summaryOnly && options.detailOnly) throw new TaskIssue('请说明需要展示汇总还是明细。')
  if(!stats.count && !other?.stats.count) return '没有符合筛选条件的项目。'
  const onlyAverage=options.summaryOnly && /(?:只|仅).{0,3}(?:平均|均值)/u.test(options.text)
  function combined(a:string,b?:string) {
    return b?'第一组'+a+'\n第二组'+b:a
  }
  const summary=combined(stats.count?totals(stats,onlyAverage):'没有符合条件的项目。',
    other && (other.stats.count?totals(other.stats,onlyAverage):'没有符合条件的项目。'))
  const checksText=options.duplicates?combined(repeated(checks,options.dedup,data.scoped),
    other && repeated(other.checks,options.dedup,data.scoped)):''
  if(options.summaryOnly && !stats.groups && !other && !options.average && !options.duplicates) {
    if(stats.totals.length===1 && /只(?:给我?|要|输出)?数字|不带单位/u.test(options.text)) return stats.totals[0].quantity
    const values=stats.totals.map(item=>item.quantity+item.unit)
    return values.join('，')
  }
  const first=detailsFirst(data,order)
  const items=options.summaryOnly?'':details(data)
  const total=options.detailOnly?'':summary
  const sep=options.table?'\n\n':'\n'
  return [...first?[items,total]:[total,items],checksText].filter(Boolean).join(sep)
}

/** 对普通清单逐项核实，可保留模型正确的换行、空格和加粗。不删除数字之间的空格或负号。 */
function equivalent(data:TaskData,draft:string,order?:Order) {
  const {options,rows,stats}=data
  if(!rows.length || data.other || options.table || options.summaryOnly || options.duplicates ||
    stats.groups || stats.shares || options.average || rows.some(row=>row.group) || draft.length>16000) return false
  const entries=rows.slice()
  if(!options.detailOnly) {
    const totals=stats.totals.map(item=>({...item,label:'合计'}))
    if(detailsFirst(data,order)) entries.push(...totals)
    else entries.unshift(...totals)
  }
  const parts=draft.trim().split(/[。，,\n]/u).map(s=>s.trim()).filter(Boolean)
  return parts.length===entries.length && entries.every(({label,quantity,unit},i)=>{
    const content=parts[i].replace(/^\*\*([^*]+)\*\*$/u,'$1')
    if(!content.startsWith(label)) return false
    const tail=content.slice(label.length)
    if(/\d$/u.test(label) && !/^[\s:：]/u.test(tail)) return false
    const value=tail.trim().replace(/^[:：]\s*/u,'')
    return value.startsWith(quantity) && value.slice(quantity.length).trim()===unit
  })
}

/** 不从模型文字猜测漏项或只替换几个数字。整份结果独立复算，包含明细顺序、重复行、单位和格式。 */
export function validateTaskAnswer(text:string,input:TaskInput,answer:string,order?:Order) {
  const unverified=(reason:string)=>({answer:reason,corrected:false,verified:false})
  if(!validTask(input)) return unverified('无法核实原始数据，请提供完整清单或算式。')
  try {
    const data=analyzeTask(input,text)
    const result=data.kind==='expression'?(data.result.rounded?'约 ':'')+data.result.value:report(data,order)
    if(data.kind==='rows' && equivalent(data,answer,order)) return {answer,corrected:false,verified:true}
    return {answer:result,corrected:answer!==result,verified:true}
  } catch (error) {
    return unverified(error instanceof TaskIssue?error.message:'无法核实原始数据，请核对清单或算式。')
  }
}
