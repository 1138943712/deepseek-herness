import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import type { ChatProgress, TaskOperation } from '../../packages/contracts/chat-progress.ts'
import type { Reference } from '../../packages/contracts/memory.ts'
import { activeRevision, dispatch, persistStep, policyCurrent, settleRunStop, UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep } from './agent-settings-runtime.ts'
import { registerUsage, settleUsage, type Turn } from './chat-service.ts'
import { chatModel } from './deepseek-chat.ts'
import { memoryStore } from './memory-store.ts'
import { measureModel } from './monitor-model.ts'
import { fanOut, Send } from './send.ts'
import type { Store } from './store.ts'
import { taskEvent } from './task-planner.ts'
import type { ConstraintIndex } from './team-constraints.ts'
import { batchFailures } from './team-diagnostics.ts'
import type { TeamModelOptions, TeamResult } from './team-model.ts'

export interface TeamContext {
  store:Store
  turn:Turn
  key:string
  request:typeof fetch
  signal:AbortSignal
  remaining:()=>number
  progress?:(event:ChatProgress)=>void
}
interface Member<T> {
  template:number
  operation:TaskOperation
  run:(options:TeamModelOptions)=>Promise<TeamResult<T>>
}
interface Decision {
  answer?:string
  checkpoint?:unknown
  used?:Reference[]
  events?:ChatProgress[]
}

/** 一条本人消息只有一个执行者。先在同一事务登记整批，释放锁后并行，所有分支结算后才能交接。 */
export function teamRuntime({store,turn,key,request,signal,remaining,progress}:TeamContext,index?:ConstraintIndex) {
  const {binding,eventKey,lease,policy}=turn
  const employee=binding.employeeId
  if(!lease || !policy || turn.recoveryVersion!==3 || !turn.verifySource || !turn.source || turn.selected) throw new UnverifiedTask()
  const options={key,request,signal,maxTokens:policy.maxTokens,requestTimeoutMs:policy.requestTimeoutMs}
  const current=async(db:PoolClient)=>lease.revision===await activeRevision(db,employee) && await policyCurrent(db,turn)
  const lock=(db:PoolClient)=>memoryStore(db,employee,randomUUID()).lock()

  async function batch<T>(previous:readonly number[],jobs:Member<T>[],
    combine:(values:T[],db:PoolClient)=>Promise<Decision>) {
    if(!lease || !policy) throw new UnverifiedTask()
    const started=jobs.map(job=>taskEvent(job.operation,10))
    const step=previous.length+1
    const constraints=step===1?index:undefined
    const fixed=constraints?taskEvent(250):undefined
    if(lease.step!==step || !jobs.length || jobs.length>5 || previous.length+jobs.length>policy.maxSteps)
      throw new UnverifiedTask()
    signal.throwIfAborted()
    await turn.verifySource?.()
    await store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db)) throw new UnverifiedTask()
      const {rows}=await db.query(`SELECT step_no,status_code,template_version,model_id FROM app.chat_usage
        WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[employee,eventKey])
      if(rows.length!==previous.length || rows.some((row,i)=>row.step_no!==i+1 ||
        row.status_code!==ChatStatus.Completed || row.template_version!==previous[i] ||
        row.model_id!==chatModel)) throw new UnverifiedTask()
      for(const [offset,job] of jobs.entries())
        if(!await registerUsage(db,employee,eventKey,job.template,step+offset)) throw new UnverifiedTask()
      if(fixed) await recordAgentStep(db,eventKey,step,'constraints_saved')
      await dispatch(db,turn,step,fixed?[fixed,...started]:started,constraints)
      signal.throwIfAborted()
    })
    // 只分派本波已登记的步骤。按原序结算，网络回来的先后不影响步骤归属。
    const sends=jobs.map((job,i)=>new Send(String(step+i),job))
    const settled=await fanOut(sends,{concurrency:jobs.length,signal},async(job,i)=>{
      if(i===0 && fixed) progress?.(fixed)
      progress?.(started[i])
      signal.throwIfAborted()
      const now=performance.now()
      let result:TeamResult<T>
      try {
        result=await measureModel(chatModel,'chat',false,()=>job.run(options),r=>!r.failure)
      } catch(error) {
        result={inputTokens:null,outputTokens:null,failure:signal.aborted?'cancelled':
          error instanceof Error && error.name==='TimeoutError'?'timeout':'unconfirmed'}
      }
      return {result,elapsed:performance.now()-now}
    })
    const replies=settled.map((reply):{result:TeamResult<T>;elapsed?:number}=>reply.status==='fulfilled'
      ? reply.value
      : {result:{inputTokens:null,outputTokens:null,failure:signal.aborted?'cancelled':'unconfirmed'}})
    const failures=batchFailures(step,replies.map(reply=>reply.result))
    async function settle(db:PoolClient) {
      for(const [offset,{result,elapsed}] of replies.entries()) {
        await settleUsage(db,employee,eventKey,result,!result.failure,step+offset)
        if(elapsed!==undefined) await recordAgentStep(db,eventKey,step+offset,'model',elapsed)
      }
      for(const {step:position,kind} of failures.details) await recordAgentStep(db,eventKey,position,kind)
    }
    async function stop(db:PoolClient,reason:'unconfirmed'|'budget'|'stale') {
      // 任务终态只提交一次，首个失败由 settleRunStop 登记，其他分支的异常逐步记入同一事务。
      const primary=reason==='unconfirmed'?failures.stops[0]:undefined
      for(const branch of failures.stops) if(branch!==primary)
        await recordAgentStep(db,eventKey,branch.step,branch.cause)
      await settleRunStop(db,turn,primary?.step??step,signal,primary?.cause??reason)
    }
    const saved=await store.transaction(binding,async db=>{
      await lock(db)
      await settle(db)
      const values:T[]=[]
      for(const {result} of replies) if(!result.failure) values.push(result.value)
      const failed=values.length!==replies.length
      if(!await current(db) || signal.aborted || failed || !remaining()) {
        await stop(db,signal.aborted || !remaining()?'budget':failed?'unconfirmed':'stale')
        return
      }
      const decision=await combine(values,db)
      const events=[...jobs.map(job=>taskEvent(job.operation)),...decision.events??[]]
      signal.throwIfAborted()
      await persistStep(db,turn,step,remaining(),{...decision,batchSize:jobs.length,
        template:jobs[0].template,events})
      return {events,answer:decision.answer}
    }).catch(async error=>{
      // 事务异常只核对原登记。响应丢失但已落库时，不再触碰新断点。
      await store.transaction(binding,async db=>{
        const pending=await db.query(`SELECT step_no FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2
          AND step_no BETWEEN $3 AND $4 AND status_code=10 FOR UPDATE`,[employee,eventKey,step,step+jobs.length-1])
        if(pending.rowCount===jobs.length) {
          await settle(db)
          await stop(db,'unconfirmed')
        }
      })
      throw error
    })
    if(!saved) {
      for(const job of jobs) progress?.(taskEvent(job.operation,30))
      signal.throwIfAborted()
      throw Error('协作步骤未能核实，已停止后续请求。')
    }
    if(!saved.answer) lease.step=step+jobs.length
    for(const event of saved.events) progress?.(event)
    return saved.answer
  }

  async function decline(message:string,kind:'budget'|'missing_context'|'forbidden'='budget') {
    if(!lease) throw new UnverifiedTask()
    await turn.verifySource?.()
    signal.throwIfAborted()
    await store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db)) throw new UnverifiedTask()
      await recordAgentStep(db,eventKey,lease.step,kind)
      turn.task=undefined
      await persistStep(db,turn,lease.step,remaining(),{answer:message})
    })
    return message
  }
  return {batch,decline}
}
