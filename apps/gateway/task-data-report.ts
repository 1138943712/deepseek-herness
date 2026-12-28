import type { TaskInput, TaskRow } from '../../packages/contracts/task-tools.ts'
import { aggregate, compareRows, duplicates, selectRows, taskOptions } from './task-data-rows.ts'
import { calculate, TaskIssue } from './task-data-decimal.ts'

/** 所有分支都从原始行复算，不依赖模型发送的数据、工具回执或上轮模型答案。 */
export function analyzeTask(input:TaskInput,text:string) {
  const options=taskOptions(text)
  if(input.expression!==undefined) return {kind:'expression' as const,options,result:calculate(input.expression)}
  if(options.compare && !input.compare) throw new TaskIssue('请列出需要比较的两组清单。')
  const rows=selectRows(input.rows,options)
  const other=input.compare && selectRows(input.compare,options)
  const checks=duplicates(input.rows)
  const changes=other && compareRows(rows,other)
  return {kind:'rows' as const,options,rows,checks,changes,stats:aggregate(rows,options),
    other:other && {rows:other,checks:duplicates(input.compare??[]),stats:aggregate(other,options)}}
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
