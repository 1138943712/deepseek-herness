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
import type { Store } from './store.ts'
import { taskEvent } from './task-planner.ts'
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
export function teamRuntime({store,turn,key,request,signal,remaining,progress}:TeamContext) {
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
      await dispatch(db,turn,step,started)
      signal.throwIfAborted()
    })
    const replies=await Promise.all(jobs.map(async(job,i)=>{
      const now=performance.now()
      let result:TeamResult<T>
      try {
        progress?.(started[i])
        signal.throwIfAborted()
        result=await measureModel(chatModel,'chat',false,()=>job.run(options),r=>!r.failure)
      } catch(error) {
        result={inputTokens:null,outputTokens:null,failure:signal.aborted?'cancelled':
          error instanceof Error && error.name==='TimeoutError'?'timeout':'unconfirmed'}
      }
      return {result,elapsed:performance.now()-now}
    }))
    async function settle(db:PoolClient) {
      for(const [offset,{result,elapsed}] of replies.entries()) {
        await settleUsage(db,employee,eventKey,result,!result.failure,step+offset)
        await recordAgentStep(db,eventKey,step+offset,'model',elapsed)
      }
    }
    const saved=await store.transaction(binding,async db=>{
      await lock(db)
      await settle(db)
      const values:T[]=[]
      for(const [offset,{result}] of replies.entries()) {
        if(result.failure) {
          if(['invalid_output','invalid_arguments','forbidden'].includes(result.failure))
            await recordAgentStep(db,eventKey,step+offset,result.failure==='forbidden'?'forbidden':
              result.failure==='invalid_output'?'invalid_output':'invalid_arguments')
        } else values.push(result.value)
      }
      const failed=replies.findIndex(r=>r.result.failure)
      const failure=replies[failed]?.result.failure
      if(!await current(db) || signal.aborted || failure || !remaining()) {
        const reason=signal.aborted || !remaining()?'budget':!failure?'stale':
          failure==='timeout' || failure==='unavailable'?failure:'unconfirmed'
        // 失败属于实际请求的序号，不能把后续角色的异常记在批首的成功角色上。
        await settleRunStop(db,turn,reason==='budget' || failed<0 ? step : step+failed,signal,reason)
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
          await settleRunStop(db,turn,step,signal,'unconfirmed')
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
