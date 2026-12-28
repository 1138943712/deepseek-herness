import type { TaskInput, TaskRow } from '../../packages/contracts/task-tools.ts'
import { aggregate, compareRows, duplicates, selectRows, taskOptions } from './task-data-rows.ts'
import { calculate, TaskIssue } from './task-data-decimal.ts'

/** 只有单独、明确的肯定指令能将查重范围从筛选结果扩大到原清单。 */
function wholeList(text:string) {
  if(/不|别|无需|禁止|切勿|仅|只|排除|取消|忽略|避免|拒绝|不要|跳过/u.test(text)) return false
  return text.split(/[,;。!?、:]/u).some(part=>
    /^(?:请|帮我|再|另行|同时|并|核对|检查|查找|对|按)*(?:原始清单|原始数据|全部行)(?:的|进行|中)?(?:查重|重复项?)$/u.test(part))
}

/** 所有分支都从原始行复算，不依赖模型发送的数据、工具回执或上轮模型答案。 */
export function analyzeTask(input:TaskInput,text:string) {
  const options=taskOptions(text)
  if(input.expression!==undefined) return {kind:'expression' as const,options,result:calculate(input.expression)}
  if(options.compare && !input.compare) throw new TaskIssue('请列出需要比较的两组清单。')
  if(/分页|每页|第[零一二三四五六七八九十百两\d]+页|上[一]?页|下[一]?页/u.test(options.text))
    throw new TaskIssue('当前清单不支持分页，请直接提供需要核对的行，或指定数量范围。')
  const rows=selectRows(input.rows,options)
  const other=input.compare && selectRows(input.compare,options)
  // 有范围限制时只向复核提供范围内的重复项。显式核对原始清单和无限制的排序保留原行号。
  const scoped=(options.filter.length>0 || options.top!==undefined) && !wholeList(options.text)
  const checked=(source:TaskRow[],selected:TaskRow[])=>duplicates(!scoped?source:
    options.dedup?selectRows(source,{...options,dedup:false}):selected)
  const checks=checked(input.rows,rows)
  const changes=other && compareRows(rows,other)
  return {kind:'rows' as const,options,rows,checks,scoped,changes,stats:aggregate(rows,options),
    other:other && {rows:other,checks:checked(input.compare??[],other),stats:aggregate(other,options)}}
}

export type TaskData=Extract<ReturnType<typeof analyzeTask>,{kind:'rows'}>
type Cell=string|number|null
function markdown(columns:string[],values:Cell[][]) {
  // 名称和单位已通过白名单，空单位与缺项分别显示。
  const line=(cells:Cell[])=>'| '+cells.map(s=>s===null?'缺项':s===''?'—':s).join(' | ')+' |'
  return [line(columns),line(columns.map(()=>'---')),...values.map(line)].join('\n')
}

export function name(row:Pick<TaskRow,'label'|'group'>) {
  return (row.group?row.group+' / ':'')+row.label
}
export function share(data:TaskData,index:number) {
  const item=data.stats.shares?.[index]
  if(!item) return ''
  return item.percent===null?'总量为零，无法计算':(item.rounded?'约 ':'')+item.percent+'%'
}

export function quantityTable(data:TaskData) {
  const {rows,changes,stats}=data
  if(changes) {
    return markdown(['项目','单位','第一组','第二组','差额（第二组减第一组）'],
      changes.map(change=>[name(change),change.unit,change.before,change.after,change.delta]))
  }
  const grouped=rows.some(row=>row.group)
  return markdown([...(grouped?['分组']:[]),'项目','数量','单位',...(stats.shares?['占比']:[])],
    rows.map((row,i)=>[...(grouped?[row.group??'']:[]),row.label,row.quantity,row.unit,
      ...(stats.shares?[share(data,i)]:[])]))
}
