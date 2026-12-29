import { fields, positive } from './memory.ts'

/** 仅来自本人主动选择的文字排版建议。码值不可复用，模型、旧答案和任意自由文本均不能新增选项。 */
export const LessonStatus = { Pending:10, Active:20, Disabled:30 } as const
export const LessonStyle = { Conclusion:10, Short:20, Sections:30, Checklist:40, Risk:50, Examples:60 } as const
export const lessonStatusRegistry = {
  field:'app.agent_lesson.status_code', codes:LessonStatus, labels:{10:'待确认',20:'生效',30:'停用'},
  introducedIn:22, deprecatedIn:null, defaultValue:LessonStatus.Pending, nullMeaning:undefined,
} as const
export const lessonStyleRegistry = {
  field:'app.agent_lesson.style_code', codes:LessonStyle, labels:{
    10:'先给结论，再说明理由',20:'使用短句，减少重复',30:'分段并添加小标题',
    40:'按步骤列出清单',50:'单列风险和应对建议',60:'用简短示例说明要点',
  }, introducedIn:22, deprecatedIn:null, defaultValue:undefined, nullMeaning:undefined,
} as const
export const lessonOptions:readonly string[] = Object.values(lessonStyleRegistry.labels)
export type LessonAction = 'enable'|'disable'|'edit'|'delete'
export interface Lesson {
  id:string
  workId:string
  versionNo:number
  statusCode:number
  content:string
  changedAt:string
}
export interface WorkSummary {
  id:string
  rootId:string
  parentId:string|null
  versionNo:number
  title:string
  createdAt:string
}
export interface Work extends WorkSummary { question:string; brief:string; answer:string }
export interface WorkPage { list:WorkSummary[]; total:number; pageNum:number; pageSize:number }

export function isWorkId(value:unknown):value is string {
  return typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value)
}
function instant(value:unknown) {
  return typeof value==='string' && /(?:Z|[+-]\d\d:\d\d)$/u.test(value) && Number.isFinite(Date.parse(value))
}
function summary(row:Record<string,unknown>) {
  return isWorkId(row.id) && isWorkId(row.rootId) && positive(row.versionNo) &&
    (row.versionNo===1 ? row.id===row.rootId && row.parentId===null : row.id!==row.rootId && isWorkId(row.parentId)) &&
    typeof row.title==='string' && row.title.length>0 && Array.from(row.title).length<=80 && instant(row.createdAt)
}
const summaryFields=['id','rootId','parentId','versionNo','title','createdAt']
export function isWorkSummary(value:unknown):value is WorkSummary {
  return fields(value,summaryFields) && summary(value)
}
export function isWork(value:unknown):value is Work {
  return fields(value,[...summaryFields,'question','brief','answer']) && summary(value) &&
    [value.question,value.brief,value.answer].every(v=>typeof v==='string' && !!v.trim() && v.length<=262144)
}
export function isWorkPage(value:unknown):value is WorkPage {
  return fields(value,['list','total','pageNum','pageSize']) && positive(value.pageNum) &&
    positive(value.pageSize) && value.pageSize<=100 && (value.total===0 || positive(value.total)) &&
    Array.isArray(value.list) && value.list.length<=Math.min(value.total,value.pageSize) && value.list.every(isWorkSummary)
}
export function isLesson(value:unknown):value is Lesson {
  return fields(value,['id','workId','versionNo','statusCode','content','changedAt']) &&
    isWorkId(value.id) && isWorkId(value.workId) && positive(value.versionNo) && instant(value.changedAt) &&
    Object.values(LessonStatus).some(code=>value.statusCode===code) &&
    typeof value.content==='string' && lessonOptions.includes(value.content)
}
