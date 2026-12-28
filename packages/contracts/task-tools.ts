/** 网关从本人消息归一化的数量行。数量以十进制字符串传递，单位和分组不由模型补写。 */
export interface TaskRow {
  label:string
  quantity:string
  unit:string
  group?:string
}

export interface TaskInput {
  rows: TaskRow[]
  compare?: TaskRow[]
  expression?: string
}

/** 模型协议中的工具名。模型不能在参数中另带表格、算式、员工或会话标识。 */
export const taskToolNames=['calculate','aggregate_data','compare_data','find_duplicates',
  'sort_filter','get_task_context','validate_result','generate_table'] as const
export type TaskToolName=typeof taskToolNames[number]
export interface TaskCall {id:string; name:TaskToolName}
export function isTaskToolName(value:unknown):value is TaskToolName {
  return taskToolNames.some(name=>name===value)
}
