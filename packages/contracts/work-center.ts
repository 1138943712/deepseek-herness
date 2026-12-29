import { fields, positive } from './memory.ts'
import { isWorkId, lessonOptions, type LessonAction } from './work-records.ts'
import { isControlCommand,isRunMonitor,type ControlCommand,type RunMonitor } from './run-control.ts'

export const centerPath='/api/v1/agent-center'
export interface RunSummary {
  monitor?:RunMonitor
  stageCode:number
  startedAt:string
  resumed:boolean
  workId:string|null
  operations:string[]
  steps:{step:number;kind:number;tool:number|null;ms:number|null;reason:number|null}[]
  calls:{step:number;template:number;status:number;estimate:string|null;cost:string|null}[]
}
export interface Timeline { list:RunSummary[]; nextCursor:string|null; hasMore:boolean }
export type CenterQuery =
  | {kind:'timeline';cursor:string|null;monitor?:true}
  | ({kind:'control'} & ControlCommand)
  | {kind:'versions';page:number}
  | {kind:'work'|'remove';id:string}
  | {kind:'lessons'}
  | {kind:'feedback';id:string;content:string}
  | {kind:'change';id:string;action:LessonAction;versionNo:number;content?:string}

export function centerQuery(method:string|undefined,url:URL,body?:unknown):CenterQuery|undefined {
  const path=url.pathname.slice(centerPath.length)
  if(!url.pathname.startsWith(centerPath+'/')) return
  const params=url.searchParams
  if(method==='GET' && body===undefined) {
    if(path==='/runs') {
      const cursor=params.get('cursor')
      const monitor=params.get('monitor')==='1'
      if(params.size===Number(monitor)+Number(cursor!==null) && (cursor===null || /^[a-f0-9]{64}$/u.test(cursor)))
        return monitor?{kind:'timeline',cursor,monitor}:{kind:'timeline',cursor}
    }
    if(path==='/versions') {
      const page=params.get('pageNum')
      if(!params.size || params.size===1 && page && /^[1-9]\d{0,5}$/u.test(page)) return {kind:'versions',page:Number(page??1)}
    }
    if(path==='/lessons' && !params.size) return {kind:'lessons'}
    if(!params.size && path.startsWith('/versions/') && isWorkId(path.slice(10))) return {kind:'work',id:path.slice(10)}
  }
  if(method!=='POST' || params.size) return
  if(path==='/run-controls' && isControlCommand(body)) return {kind:'control',...body}
  if(path==='/remove-project' && fields(body,['rootId']) && isWorkId(body.rootId)) return {kind:'remove',id:body.rootId}
  if(path==='/feedback' && fields(body,['workId','content']) && isWorkId(body.workId) &&
    typeof body.content==='string' && lessonOptions.includes(body.content)) return {kind:'feedback',id:body.workId,content:body.content}
  if(path==='/lessons' && (fields(body,['id','versionNo','action']) || fields(body,['id','versionNo','action','content'])) &&
    isWorkId(body.id) && positive(body.versionNo)) {
    const {id,versionNo,action,content}=body
    if(action==='edit' && typeof content==='string' && lessonOptions.includes(content))
      return {kind:'change',id,versionNo,action,content}
    if(!('content' in body) && (action==='delete' || action==='enable' || action==='disable'))
      return {kind:'change',id,versionNo,action}
  }
}

export function isTimeline(value:unknown):value is Timeline {
  const money=(s:unknown)=>s===null || typeof s==='string' && /^\d{1,10}(?:\.\d{1,10})?$/u.test(s)
  if(!fields(value,['list','nextCursor','hasMore']) || typeof value.hasMore!=='boolean' ||
    !(value.hasMore?typeof value.nextCursor==='string' && /^[a-f0-9]{64}$/u.test(value.nextCursor):value.nextCursor===null) ||
    !Array.isArray(value.list) || value.list.length>20 || value.hasMore && value.list.length!==20) return false
  const base=['stageCode','startedAt','resumed','workId','operations','steps','calls']
  return value.list.every(r=>(fields(r,base) || fields(r,[...base,'monitor']) && isRunMonitor(r.monitor) &&
    (!r.monitor.control || r.stageCode===10 && r.monitor.control.stateCode!==20 ||
      r.stageCode===20 && r.monitor.control.stateCode!==30)) &&
    positive(r.stageCode) && typeof r.startedAt==='string' && Number.isFinite(Date.parse(r.startedAt)) && typeof r.resumed==='boolean' &&
    (r.workId===null || isWorkId(r.workId)) && Array.isArray(r.operations) && r.operations.length<=64 &&
    r.operations.every(op=>typeof op==='string' && op.length<=120) && Array.isArray(r.steps) &&
    r.steps.every(s=>fields(s,['step','kind','tool','ms','reason']) && positive(s.step) && positive(s.kind) &&
      (s.tool===null || positive(s.tool)) && (s.ms===null || s.ms===0 || positive(s.ms)) && (s.reason===null || positive(s.reason))) &&
    Array.isArray(r.calls) && r.calls.length<=12 && r.calls.every((c,i)=>fields(c,['step','template','status','estimate','cost']) &&
      c.step===i+1 && positive(c.template) && positive(c.status) && money(c.estimate) && money(c.cost)))
}
