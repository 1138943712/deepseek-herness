import type { IncomingMessage } from 'node:http'
import type { PoolClient } from 'pg'
import { centerQuery, isTimeline, type CenterQuery, type RunSummary } from '../../packages/contracts/work-center.ts'
import { Reason, AuditAction, AuditOutcome } from '../../packages/contracts/enums.ts'
import { isChatProgress, progressText } from '../../packages/contracts/chat-progress.ts'
import { readInput } from './memory-api.ts'
import { changeLesson, createLesson, deleteWork, listLessons, listWorks, readWork } from './work-records.ts'
import { Rejected, type Binding, type Store } from './store.ts'
import { controlRun,runMonitor,runCursorSql } from './run-control.ts'
import { changesAllowed } from './agent-recovery.ts'

/** 排序以原消息创建时间为准。回执、计量、恢复不会把旧任务移动到已读页。只投影固定字段。 */
async function timeline(db:PoolClient,binding:Binding,cursor:string|null,monitor=false) {
  const {rows}=await db.query<Omit<RunSummary,'operations'> & {
    cursor:string;progress:unknown;recover_until:Date;expired:boolean
    event_key:string;step_no:number;memory_revision:string;checkpoint:Buffer
  }>(`WITH runs AS (
    SELECT r.employee_id,r.event_key,r.stage_code,r.progress,r.resumed_at,r.recover_until,e.created_at,
      r.step_no,r.memory_revision,
      CASE WHEN $4::boolean AND r.stage_code=10 AND r.progress @> '[{"operationCode":400}]'
        THEN r.checkpoint END AS checkpoint,
      `+runCursorSql+` AS cursor
      FROM app.agent_run r JOIN app.memory_event e USING(employee_id,event_key)
      WHERE r.employee_id=$1 AND r.auth_version=$2
    ), page AS (
      SELECT * FROM runs WHERE $3::text IS NULL OR (created_at,event_key) <
       (SELECT created_at,event_key FROM runs WHERE cursor=$3) ORDER BY created_at DESC,event_key DESC LIMIT 21
    )
    SELECT p.cursor,p.stage_code AS "stageCode",p.created_at AS "startedAt",p.resumed_at IS NOT NULL AS resumed,
      w.id AS "workId",p.progress,p.recover_until,p.recover_until<=clock_timestamp() AS expired,
      p.event_key,p.step_no,p.memory_revision,p.checkpoint,
      coalesce((SELECT jsonb_agg(jsonb_build_object('step',u.step_no,'template',u.template_version,'status',u.status_code,
        'estimate',u.estimated_cost::text,'cost',u.cost::text) ORDER BY u.step_no) FROM app.chat_usage u
        WHERE u.employee_id=$1 AND u.event_key=p.event_key),'[]') AS calls,
      coalesce((SELECT jsonb_agg(jsonb_build_object('step',s.step_no,'kind',s.kind_code,'tool',s.tool_code,
        'ms',s.elapsed_ms,'reason',s.delivery_reason_code) ORDER BY s.occurred_at) FROM app.work_steps(p.event_key) s),'[]') AS steps
    FROM page p LEFT JOIN app.agent_work w USING(employee_id,event_key)
    ORDER BY p.created_at DESC,p.event_key DESC`,[binding.employeeId,binding.version,cursor,monitor])
  const list=rows.slice(0,20).map(({cursor:id,progress,recover_until,expired,event_key,step_no,memory_revision,checkpoint,...row})=>{
    if(!Array.isArray(progress) || !progress.every(isChatProgress)) throw Error('无效任务进度')
    const summary=monitor?runMonitor(id,row.stageCode,progress,recover_until,expired,row.steps.filter(s=>s.kind===120).length):undefined
    if(summary?.control?.canAmend) Object.assign(summary.control,
      changesAllowed(binding,{event_key,step_no,memory_revision,checkpoint}))
    return {...row,startedAt:new Date(row.startedAt).toISOString(),operations:progress.map(progressText),
      ...summary?{monitor:summary}:{}}
  })
  const result={list,hasMore:rows.length>20,nextCursor:rows.length>20?rows[19].cursor:null}
  if(!isTimeline(result)) throw Error('任务流水无法核实')
  return result
}

export async function runCenter(db:PoolClient,binding:Binding,requestId:string,query:CenterQuery,
  rememberCancel?:(marker:string)=>void) {
  switch(query.kind) {
    case 'timeline':return timeline(db,binding,query.cursor,query.monitor)
    case 'control': {
      const marker=await controlRun(db,binding,requestId,query)
      if(marker) rememberCancel?.(marker)
      return null
    }
    case 'versions':return listWorks(db,binding,query.page)
    case 'work': {
      const work=await readWork(db,binding,query.id)
      if(!work) throw new Rejected(Reason.NotFound)
      return work
    }
    case 'remove': {
      const root=await db.query('SELECT 1 FROM app.agent_work WHERE employee_id=$1 AND auth_version=$2 AND id=$3 AND root_id=id',
        [binding.employeeId,binding.version,query.id])
      if(!root.rowCount || !await deleteWork(db,binding,query.id,requestId)) throw new Rejected(Reason.NotFound)
      return null
    }
    case 'lessons':return listLessons(db,binding)
    case 'feedback':return createLesson(db,binding,query.id,query.content,query.content,requestId)
    case 'change':return changeLesson(db,binding,query.id,query.versionNo,query.action,query.content,requestId)
  }
}
export async function centerRequest(req:IncomingMessage,url:URL,store:Store,binding:Binding,requestId:string,
  cancel?:(marker:string)=>void) {
  const query=centerQuery(req.method,url,req.method==='POST'?await readInput(req):undefined)
  if(!query) throw new Rejected(Reason.InvalidField)
  let stopped:string|undefined
  try {
    const data=await store.transaction(binding,db=>runCenter(db,binding,requestId,query,marker=>{stopped=marker}))
    if(stopped) cancel?.(stopped)
    return data
  } catch(error) {
    if(query.kind==='control') {
      const denied=error instanceof Rejected
      await store.audit(binding,requestId,AuditAction.Reconcile,denied?AuditOutcome.Denied:AuditOutcome.Error,
        denied?error.code:Reason.InternalError)
    } else if(error instanceof Rejected && error.code===Reason.NotFound)
      await store.audit(binding,requestId,req.method==='GET'?AuditAction.AssetAccess:AuditAction.MemoryChange,AuditOutcome.Denied,Reason.NotFound)
    throw error
  }
}
