import { runTeamTask, useTeam } from './team-task.ts'
import type { PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import type { AgentStepKind } from '../../packages/contracts/agent-settings.ts'
import type { ChatProgress } from '../../packages/contracts/chat-progress.ts'
import type { Store } from './store.ts'
import { memoryStore } from './memory-store.ts'
import { activeRevision, dispatch, persistStep, policyCurrent, settleRunStop, UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep } from './agent-settings-runtime.ts'
import { agentTools } from './agent-tools.ts'
import { taskEvent, taskPlanner, type Decision } from './task-planner.ts'
import { measureModel } from './monitor-model.ts'
import { chatModel } from './deepseek-chat.ts'
import { registerUsage, settleUsage, type Turn } from './chat-service.ts'

export const taskTemplateVersion=20
const exhausted='本轮已达到执行限制，无法核实完整结果。请缩小范围后再试。'
const invalid='无法可靠核实当前任务，请检查清单、单位和要求。'

/** 模型只负责选择本轮工具和提出答复。网关负责权限、结果复算、计量与恢复。 */
export async function runTask(store:Store,turn:Turn,query:ReturnType<typeof agentTools>,key:string,
  request:typeof fetch,signal:AbortSignal,remaining:()=>number,progress?:(event:ChatProgress)=>void) {
  const {binding,eventKey}=turn
  const {employeeId}=binding
  const lease=turn.lease!,policy=turn.policy!,start=lease.step
  const planner=taskPlanner(turn.task!,turn.text,policy,query,key)
  const lock=(db:PoolClient)=>memoryStore(db,employeeId,randomUUID()).lock()
  const current=async(db:PoolClient)=>lease.revision===await activeRevision(db,employeeId) && await policyCurrent(db,turn)
  const notice=planner.prepare()
  if(notice) {
    if(!('resume' in notice && notice.resume)) turn.task=undefined
    await store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db)) throw new UnverifiedTask()
      await recordAgentStep(db,eventKey,start,notice.kind)
      await persistStep(db,turn,start,remaining(),{answer:notice.answer})
    })
    return notice.answer
  }
  const context={store,turn,key,request,signal,remaining,progress}
  if(useTeam(context,planner)) return runTeamTask(context,planner)
  if(turn.recoveryVersion===3 && turn.source && turn.verifySource && !turn.selected &&
      start===1 && lease.checkpoint===undefined && planner.local()) {
    signal.throwIfAborted()
    await turn.verifySource()
    const result=await store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db)) throw new UnverifiedTask()
      // 断电接管、重复执行或有旧模型登记时不能另算一份答复。整轮本地完成不写模型用量。
      const owned=await db.query(`SELECT 1 FROM app.agent_run
        WHERE employee_id=$1 AND event_key=$2 AND execution_id=$3 AND auth_version=$4 AND marker=$5
          AND stage_code=10 AND step_no=1 AND lease_until>clock_timestamp() AND recover_until>clock_timestamp()
        FOR UPDATE`,[employeeId,eventKey,lease.owner,binding.version,lease.marker])
      if(owned.rowCount!==1) throw Error('任务已停止或执行权已失效')
      const prior=await db.query('SELECT 1 FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2 LIMIT 1',
        [employeeId,eventKey])
      if(prior.rowCount!==0) throw new UnverifiedTask()
      signal.throwIfAborted()
      if(!remaining()) throw new UnverifiedTask()
      const now=performance.now()
      // 仍使用原有工具注册、权限校验与超时机制，内部调用号只在本轮内使用。
      const calls=planner.pending().map(name=>({id:'local_'+name,name}))
      const notes:{kind:AgentStepKind;tool?:string;elapsed?:number}[]=[]
      const {events}=await planner.execute(db,calls,signal,(kind,tool,elapsed)=>notes.push({kind,tool,elapsed}))
      const final=planner.deliver('')
      if(!final.verified || planner.pending().length || planner.needsPreference()) throw new UnverifiedTask()
      for(const row of notes) await recordAgentStep(db,eventKey,start,row.kind,row.elapsed,row.tool)
      await recordAgentStep(db,eventKey,start,'local_result',performance.now()-now)
      events.push(taskEvent(80),taskEvent(230))
      signal.throwIfAborted()
      const budget=remaining()
      if(!budget) throw new UnverifiedTask()
      await persistStep(db,turn,start,budget,{answer:final.answer,used:final.used,template:taskTemplateVersion,events})
      return {answer:final.answer,events}
    })
    signal.throwIfAborted()
    for(const event of result.events) progress?.(event)
    return result.answer
  }
  for(let step=start;step<=policy.maxSteps;step++) {
    signal.throwIfAborted()
    lease.step=step
    await turn.verifySource?.()
    await store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db)) throw new UnverifiedTask()
      if(turn.resumed && step===start) {
        const {rows}=await db.query(`SELECT step_no,status_code,template_version,model_id FROM app.chat_usage
          WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[employeeId,eventKey])
        if(rows.length!==step-1 || rows.some((row,i)=>row.step_no!==i+1 || row.status_code!==ChatStatus.Completed
          || row.template_version!==taskTemplateVersion || row.model_id!==chatModel)) throw new UnverifiedTask()
        if(step>1) await planner.restore(db,lease.checkpoint,step,signal)
      }
      signal.throwIfAborted()
      if(!await registerUsage(db,employeeId,eventKey,taskTemplateVersion,step)) throw new UnverifiedTask()
      await dispatch(db,turn,step)
      signal.throwIfAborted()
    })
    const begin=taskEvent(planner.pending().length?10:130,10)
    const now=performance.now()
    let result:Decision
    try {
      progress?.(begin)
      signal.throwIfAborted()
      result=await measureModel(chatModel,'chat',false,()=>planner.decide(signal,request),item=>!item.failure && !item.fault)
    } catch(error) {
      result={inputTokens:null,outputTokens:null,failure:error instanceof Error && error.name==='TimeoutError'?'timeout':
        signal.aborted?'cancelled':'unconfirmed'}
    }
    const elapsed=performance.now()-now
    const outcome=await store.transaction(binding,async db=>{
      await lock(db)
      await settleUsage(db,employeeId,eventKey,result,!result.failure,step)
      await recordAgentStep(db,eventKey,step,'model',elapsed)
      if(!await current(db) || signal.aborted || result.failure) {
        const reason=result.failure??(signal.aborted?(remaining()?'cancelled':'budget'):'stale')
        await settleRunStop(db,turn,step,signal,reason)
        return
      }
      const events:ChatProgress[]=[begin]
      const notes:{kind:AgentStepKind;tool?:string;elapsed?:number}[]=[]
      function note(kind:AgentStepKind,tool?:string,elapsed?:number) {notes.push({kind,tool,elapsed})}
      let answer:string|undefined,used:Turn['refs']=[]
      let valid=false
      const canContinue=step<policy.maxSteps && remaining()>0
      if(result.calls) {
        if(planner.pending().length) events.push(taskEvent(10))
        const batch=await planner.execute(db,result.calls,signal,note)
        events.push(...batch.events)
      } else if(result.answer && !planner.pending().length && !planner.needsPreference()) {
        const final=planner.deliver(result.answer)
        events.push(taskEvent(80,final.verified?20:30))
        if(final.verified) {
          valid=true
          if(final.corrected) {note('correction');events.push(taskEvent(110))}
          used=final.used
          answer=final.answer
          events.push(taskEvent(130))
        } else answer=invalid
      } else {
        const fault=result.fault??'invalid_arguments'
        note(fault)
        if(fault==='forbidden') answer='本轮请求超出可用工具范围，已停止处理。'
        else if(canContinue && planner.adjust(fault)) {
          const correcting=fault==='invalid_output'
          note(correcting?'correction':'replan')
          events.push(taskEvent(correcting?110:100))
        } else answer=canContinue?invalid:exhausted
      }
      if(!canContinue && !answer) {
        if(!planner.pending().length && !planner.needsPreference() && result.calls) {
          const final=planner.deliver('')
          answer=final.answer
          valid=final.verified
          used=final.used
          events.push(taskEvent(80),taskEvent(130))
        } else answer=exhausted
      }
      if(answer && !valid) {
        if(answer===exhausted) note('budget')
        events.push(taskEvent(130,30))
        turn.task=undefined
      }
      for(const row of notes) await recordAgentStep(db,eventKey,step,row.kind,row.elapsed,row.tool)
      signal.throwIfAborted()
      await persistStep(db,turn,step,remaining(),{answer,used,template:taskTemplateVersion,checkpoint:planner.checkpoint(),events})
      return {events,answer}
    }).catch(async error=>{
      // 事务失败仍只结转刚登记的同一步，禁止自动重放外发。
      await store.transaction(binding,async db=>{
        const pending=await db.query(`SELECT 1 FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2
          AND step_no=$3 AND status_code=10 FOR UPDATE`,[employeeId,eventKey,step])
        if(pending.rowCount===1) {
          await settleUsage(db,employeeId,eventKey,result,!result.failure,step)
          await settleRunStop(db,turn,step,signal,'unconfirmed')
        }
      })
      throw error
    })
    signal.throwIfAborted()
    if(!outcome) throw Error('本轮模型或授权状态未能核实。')
    for(const event of outcome.events.slice(1)) progress?.(event)
    if(outcome.answer) return outcome.answer
  }
  throw new UnverifiedTask()
}
