import { fields } from '../../packages/contracts/memory.ts'
import { isTaskToolName, type TaskInput, type TaskCall, type TaskToolName } from '../../packages/contracts/task-tools.ts'
import type { Definition } from './read-tools.ts'
import { TaskIssue } from './task-data-decimal.ts'
import { taskOptions, validTask } from './task-data-rows.ts'
import { analyzeTask, quantityTable } from './task-data-report.ts'

function local(description:string) {
  return {readonly:true,retryable:true,timeoutMs:1000,scope:'current_task',description} as const
}

/** 权限范围、重试与超时由网关注册。工具只读本轮已核实的本人输入，不接受外部资源定位参数。 */
export const taskPolicies={
  calculate:local('精确计算当前算式，返回数值和是否经过四舍五入。'),
  aggregate_data:local('对当前任务按要求筛选并分单位汇总，包含要求的分组、平均值和占比。'),
  compare_data:local('对齐两组项目、分组和单位，计算第二组减第一组的差额，缺项不推断为零。'),
  find_duplicates:local('检查同组同名同单位的重复项目，返回原始行号和数量。'),
  sort_filter:local('按本轮筛选条件和数量顺序返回清单，数量相同保留原顺序。'),
  get_task_context:local('读取本轮已确认的原始清单或算式，不返回其他会话或历史消息。'),
  validate_result:local('根据原始数据独立复算用于核对的数量、单位和结果。请对照检查再回答。'),
  generate_table:local('按当前任务要求生成清单或对比结果的 Markdown 表格。'),
} as const satisfies Record<TaskToolName,ReturnType<typeof local>>

export function taskPlan(text:string,input:TaskInput):TaskToolName[] {
  if(!validTask(input)) return []
  if(input.expression!==undefined) return ['calculate','get_task_context','validate_result']
  const opts=taskOptions(text)
  const names:TaskToolName[]=[]
  if(opts.duplicates) names.push('find_duplicates')
  if(opts.sort || opts.filter.length || opts.filterAsked) names.push('sort_filter')
  if(input.compare) names.push('compare_data')
  names.push('aggregate_data')
  if(opts.table) names.push('generate_table')
  return [...names,'get_task_context','validate_result']
}

export function taskRegistry(allowed:readonly TaskToolName[]):Definition<TaskCall>[] {
  return [...new Set(allowed)].filter(isTaskToolName).map(name=>({
    name,description:taskPolicies[name].description,
    parameters:{type:'object',properties:{},additionalProperties:false},
    parse:(id,args)=>fields(args,[])?{id,name}:undefined,
    target:()=>name,
  }))
}

/** 即使上游已校验模型批次，执行时仍按当前输入二次核对。返回内容可直接 JSON 编码。 */
export function runTaskTool(name:TaskToolName,input:TaskInput,text:string):object {
  if(!taskPlan(text,input).includes(name)) throw new Error('当前任务无权调用该工具。')
  if(name==='get_task_context') return structuredClone(input)
  try {
    const data=analyzeTask(input,text)
    if(data.kind==='expression') return data.result
    const {rows,checks,changes,stats,other}=data
    switch(name) {
      case 'sort_filter': return {count:rows.length,rows,...other?{second:other.rows}:{}}
      case 'find_duplicates': return {duplicates:checks,...other?{second:other.checks}:{}}
      case 'compare_data': return {changes}
      case 'aggregate_data': return {...stats,...other?{second:other.stats}:{}}
      case 'generate_table': return {table:quantityTable(data)}
      case 'validate_result': return {sourceCount:input.rows.length,duplicateCount:checks.length,
        ...stats,...other?{second:other.stats,changes}:{}}
    }
  } catch (error) {
    if(error instanceof TaskIssue) return {clarify:error.message}
    throw error
  }
  throw new Error('当前任务无法使用该工具。')
}
