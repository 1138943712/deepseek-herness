import type { PoolClient } from 'pg'
import { AuditAction,AuditOutcome,Reason } from '../../packages/contracts/enums.ts'
import { isChatProgress,type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { RunStage as Stage } from '../../packages/contracts/agent-recovery.ts'
import { controlActions as Action,controlStates as State,pauseRequested,validInputs,
  type ControlCommand,type RunMonitor } from '../../packages/contracts/run-control.ts'
import { activeRevision,addInputs,budgetCheckpoint,amendCheckpoint,closeRun } from './agent-recovery.ts'
import { readAgentPolicy } from './agent-settings-runtime.ts'
import { memoryStore } from './memory-store.ts'
import { Rejected,type Binding } from './store.ts'

// 仅用已有的员工范围分页标识定位任务。绝不把 marker、原事件键、执行权令牌投影给页面。
export const runCursorSql=`encode(sha256(convert_to('runs/'||r.employee_id::text||'/'||
  r.auth_version::text||'/'||r.event_key,'UTF8')),'hex')`

/** 只显示最近一次分工尝试的进度。重排依赖后，上次草稿不再代表本轮完成。 */
export function runMonitor(id:string,stage:number,progress:ChatProgress[],until:Date,expired:boolean,budgetEvents=0):RunMonitor {
  const groups:RunMonitor['groups']=[]
  let attempts=0,waits=0,writing=false,amended=false,merging=false,finalizing=false
  for(const e of progress) {
    if(e.kindCode!==50) continue
    if(e.operationCode===370) {
      groups[e.groupNo-1]={groupNo:e.groupNo,titleCode:e.titleCode,after:e.after,phaseCode:null}
      continue
    }
    if(e.operationCode===250) writing=true
    if(e.operationCode===360) merging=true
    if(e.operationCode===260) finalizing=e.phaseCode===10
    if(e.operationCode===400) attempts++
    if(e.operationCode===500) waits++
    if(e.operationCode===420) amended=true
    const index=e.operationCode/10-31
    if(groups[index]) groups[index].phaseCode=e.phaseCode
  }
  if(expired || stage!==Stage.Ready && stage!==Stage.Sending) {
    for(const group of groups) if(group?.phaseCode===10) group.phaseCode=30
    return {groups,control:null}
  }
  // 版本只随人工指令前进，模型在两次读取间正常推进不会导致暂停意图丢失。
  // 同一断点反复等额度时进度会合并，但独立记录的每次预算拒绝仍须推进版本，旧指令不得复用。
  if(waits) attempts+=Math.max(0,budgetEvents-waits)
  const held=pauseRequested(progress)
  const stateCode=held?(stage===Stage.Sending?State.Pausing:State.Paused):State.Running
  const last=progress.findLast(e=>e.kindCode===50 && e.operationCode!==400)
  const code=held && last?.kindCode===50?last.operationCode:undefined
  const waitCode=code===470 || code===480 || code===490 || code===500?code:undefined
  const refused=last?.kindCode===50 && last.operationCode===390
  return {groups,control:{id,versionNo:1+2*attempts-Number(held),stateCode,until:until.toISOString(),
    canPause:writing && !held && !finalizing && attempts<3 && progress.length<48,
    ...waitCode?{waitCode}:{},canAmend:!waitCode && stateCode===State.Paused && groups.length>0 && !merging && !amended && !refused}}
}

/** 只折叠连续的“额度不足、暂停、原样继续”，保留末次等待及之前所有真实执行步骤。 */
function compactBudgetHistory(progress:ChatProgress[]) {
  let start=progress.length-2
  const at=(i:number,code:number)=>{
    const e=progress[i]
    return e?.kindCode===50 && e.operationCode===code && e.phaseCode===20
  }
  if(!at(start,500) || !at(start+1,400)) return progress
  while(start>=3 && at(start-3,500) && at(start-2,400) && at(start-1,410)) start-=3
  return [...progress.slice(0,start),...progress.slice(-2)]
}

interface ControlRow {
  marker:string; event_key:string; stage_code:number; memory_revision:string; config_version:number
  step_no:number; checkpoint:Buffer; progress:unknown; recover_until:Date; expired:boolean
}

/** 控制操作不执行模型。暂停保全当前批次，继续只交给原有领取器，取消在事务提交后才中止本进程请求。 */
export async function controlRun(db:PoolClient,binding:Binding,requestId:string,command:ControlCommand) {
  const {id,versionNo,actionCode,amendment}=command
  const args=[binding.employeeId,binding.version,id]
  await memoryStore(db,binding.employeeId,requestId).lock()
  const {rows:[row]}=await db.query<ControlRow>(`SELECT marker,event_key,stage_code,memory_revision,config_version,
    step_no,checkpoint,progress,recover_until,recover_until<=clock_timestamp() AS expired
    FROM app.agent_run r WHERE employee_id=$1 AND auth_version=$2 AND `+runCursorSql+'=$3 FOR UPDATE',args)
  if(!row) throw new Rejected(Reason.NotFound)
  if(!Array.isArray(row.progress) || !row.progress.every(isChatProgress)) throw new Rejected(Reason.Unavailable)
  const waits=row.progress.filter(e=>e.kindCode===50 && e.operationCode===500).length
  const budgetEvents=waits?(await db.query<{n:number}>(
    'SELECT count(*)::integer AS n FROM app.work_steps($1) WHERE kind_code=120',[row.event_key])).rows[0].n:0
  if(budgetEvents<waits) throw new Rejected(Reason.Unavailable)
  const {control}=runMonitor(id,row.stage_code,row.progress,row.recover_until,row.expired,budgetEvents)
  if(!control || versionNo!==control.versionNo) throw new Rejected(Reason.StaleVersion)
  if('valid' in binding && typeof binding.valid==='function' && !await binding.valid()) throw new Rejected()

  const ids=[binding.employeeId,binding.version,row.event_key]
  if(actionCode===Action.Cancel) {
    if(!await closeRun(db,binding,row.marker,Stage.Cancelled)) throw new Rejected(Reason.StaleVersion)
  } else {
    const pausing=actionCode===Action.Pause
    if(pausing ? !control.canPause : actionCode!==Action.Continue || control.stateCode!==State.Paused ||
      amendment!==undefined && !control.canAmend) throw new Rejected(Reason.StaleVersion)
    let updated:Buffer|null=null,version=row.config_version
    if(!pausing) {
      if(await activeRevision(db,binding.employeeId)!==row.memory_revision) throw new Rejected(Reason.StaleVersion)
      const current=await readAgentPolicy(db)
      if(current.configVersion!==row.config_version) {
        if(control.waitCode!==500) throw new Rejected(Reason.StaleVersion)
        try {updated=await budgetCheckpoint(db,binding,row,current)}
        catch {throw new Rejected(Reason.StaleVersion)}
        version=current.configVersion
      }
    }
    if(control.waitCode && control.waitCode!==500) {
      if(!validInputs(command.answer,control.waitCode) || amendment!==undefined) throw new Rejected(Reason.InvalidField)
      try {updated=addInputs(binding,row,command.answer)}
      catch {throw new Rejected(Reason.StaleVersion)}
    } else if(command.answer!==undefined) throw new Rejected(Reason.InvalidField)
    if(amendment!==undefined) {
      try {updated=amendCheckpoint(binding,row,amendment)}
      catch {throw new Rejected(Reason.StaleVersion)}
    }
    const event:ChatProgress={kindCode:50,operationCode:pausing?400:amendment?420:410,phaseCode:20}
    // 待执行时立即撤销旧执行权，防止继续时旧进程与新领取者并发。已登记时不碰租约和执行权。
    const progress=control.waitCode===500?compactBudgetHistory(row.progress):row.progress
    const result=await db.query(`UPDATE app.agent_run SET progress=$4::jsonb,
      checkpoint=coalesce($5::bytea,checkpoint),config_version=$8,changed_at=clock_timestamp(),
      execution_id=CASE WHEN stage_code=10 THEN gen_random_uuid() ELSE execution_id END,
      lease_until=CASE WHEN stage_code=20 THEN lease_until WHEN $6::boolean THEN recover_until ELSE clock_timestamp() END
      WHERE employee_id=$1 AND auth_version=$2 AND event_key=$3 AND stage_code=$7 AND recover_until>clock_timestamp()
        AND (stage_code=10 OR lease_until>clock_timestamp())`,
      [...ids,JSON.stringify([...progress,event]),updated,pausing,row.stage_code,version])
    if(result.rowCount!==1) throw new Rejected(Reason.StaleVersion)
  }
  await db.query('SELECT app.audit($1,$2,$3,$4,NULL)',[requestId,AuditAction.Reconcile,AuditOutcome.Success,row.marker])
  return actionCode===Action.Cancel?row.marker:undefined
}
