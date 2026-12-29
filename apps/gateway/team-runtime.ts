import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import type { ChatProgress, TaskOperation } from '../../packages/contracts/chat-progress.ts'
import type { Reference } from '../../packages/contracts/memory.ts'
import { activeRevision, dispatch, persistStep, policyCurrent, settleRunStop, UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep } from './agent-settings-runtime.ts'
import { registerUsage, settleUsage, type Turn } from './chat-service.ts'
import { chatModel } from './deepseek-chat.ts'
import { digest,memoryStore } from './memory-store.ts'
import { measureModel } from './monitor-model.ts'
import { fanOut, Send } from './send.ts'
import { readBranch,saveBranch } from './work-records.ts'
import { Rejected, type Store } from './store.ts'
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
export interface Member<T> {
  template:number
  branch?:string
  operation:TaskOperation
  run:(options:TeamModelOptions)=>Promise<TeamResult<T>>
}
export type PriorStep=number|{invalid:number}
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
  const options={key,request,signal,maxTokens:policy.maxTokens,requestTimeoutMs:policy.requestTimeoutMs,
    ...index?{styles:turn.styles,previousDraft:turn.project?.draft}:{}}
  const current=async(db:PoolClient)=>lease.revision===await activeRevision(db,employee) && await policyCurrent(db,turn)
  const lock=(db:PoolClient)=>memoryStore(db,employee,randomUUID()).lock()

  // 外层断点只记录分支序号。正文独立加密，重新领取执行权后仍按同一来源与模板读取。
  const fingerprint=(step:number,template:number,branch:string)=>
    digest('team-branch-v1',eventKey,String(step),String(template),branch)
  async function restore(step:number,template:number,branch:string) {
    if(!lease || step<1 || step>=lease.step) throw new UnverifiedTask()
    return store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db)) throw new UnverifiedTask()
      try {return await readBranch(db,turn,step,fingerprint(step,template,branch))}
      catch(error) {
        if(error instanceof Rejected) throw new UnverifiedTask()
        throw error
      }
    })
  }

  async function batch<T>(previous:readonly PriorStep[],jobs:Member<T>[],
    combine:(values:T[],db:PoolClient)=>Promise<Decision>,
    correct?:(offset:number,db:PoolClient,values:T[])=>Promise<Decision|undefined>) {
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
        row.status_code!==(typeof previous[i]==='number'?ChatStatus.Completed:ChatStatus.Unconfirmed) ||
        row.template_version!==(typeof previous[i]==='number'?previous[i]:previous[i].invalid) ||
        row.model_id!==chatModel)) throw new UnverifiedTask()
      for(const [offset,job] of jobs.entries())
        if(!await registerUsage(db,employee,eventKey,job.template,step+offset)) throw new UnverifiedTask()
      if(fixed) await recordAgentStep(db,eventKey,step,'constraints_saved')
      await dispatch(db,turn,step,fixed?[fixed,...started]:started,constraints)
      signal.throwIfAborted()
    })
    // 每个回执独立结算，不等待其他网络请求。最后一个回执和下一步断点在同一事务提交。
    const replies:{result:TeamResult<T>;elapsed?:number}[]=[]
    async function settle(db:PoolClient,offset:number) {
      const {result,elapsed}=replies[offset]
      const position=step+offset
      await settleUsage(db,employee,eventKey,result,!result.failure,position)
      if(elapsed!==undefined) await recordAgentStep(db,eventKey,position,'model',elapsed)
      for(const {kind} of batchFailures(position,[result]).details) await recordAgentStep(db,eventKey,position,kind)
    }
    async function finish(db:PoolClient,authorized:boolean) {
      const values:T[]=[]
      const failed:number[]=[]
      for(const [offset,{result}] of replies.entries()) {
        if(result.failure) failed.push(offset)
        else values.push(result.value)
      }
      const blocked=!authorized || signal.aborted || !remaining()
      let decision:Decision|undefined
      if(!blocked && !failed.length) decision=await combine(values,db)
      // 仅允许针对单个、已收到正常完成响应的格式错误再分配一次新步骤。绝不重放原登记。
      if(!blocked && failed.length===1 && correct) {
        const {result}=replies[failed[0]]
        if(result.failure==='invalid_output' && result.diagnostic==='bad_reply' && result.correctable)
          decision=await correct(failed[0],db,values)
      }
      if(!decision) {
        const {stops}=batchFailures(step,replies.map(reply=>reply.result))
        const primary=blocked?undefined:stops[0]
        for(const branch of stops) if(branch!==primary) await recordAgentStep(db,eventKey,branch.step,branch.cause)
        await settleRunStop(db,turn,primary?.step??step,signal,
          primary?.cause??(signal.aborted || !remaining()?'budget':!authorized?'stale':'unconfirmed'))
        return
      }
      const events=[...jobs.map((job,i)=>taskEvent(job.operation,failed.includes(i)?30:20)),...decision.events??[]]
      signal.throwIfAborted()
      await persistStep(db,turn,step,remaining(),{...decision,batchSize:jobs.length,
        template:jobs[0].template,events})
      return {events,answer:decision.answer}
    }
    const sends=jobs.map((job,i)=>new Send(String(step+i),job))
    const settled=await fanOut(sends,{concurrency:jobs.length},async(job,i)=>{
      const now=performance.now()
      let result:TeamResult<T>
      try {
        if(i===0 && fixed) progress?.(fixed)
        progress?.(started[i])
        signal.throwIfAborted()
        result=await measureModel(chatModel,'chat',false,()=>job.run(options),r=>!r.failure)
      } catch(error) {
        result={inputTokens:null,outputTokens:null,failure:signal.aborted?'cancelled':
          error instanceof Error && error.name==='TimeoutError'?'timeout':'unconfirmed'}
      }
      replies[i]={result,elapsed:performance.now()-now}
      return store.transaction(binding,async db=>{
        await lock(db)
        await settle(db,i)
        const authorized=await current(db)
        if(authorized && !signal.aborted && !result.failure && (job.branch || jobs.length>1 && typeof result.value==='string')) {
          const hash=fingerprint(step+i,job.template,job.branch??String(job.operation))
          await saveBranch(db,turn,step+i,hash,result.value)
        }
        if(jobs.length>1) {
          const pending=await db.query(`SELECT 1 FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2
            AND step_no BETWEEN $3 AND $4 AND status_code=10`,[employee,eventKey,step,step+jobs.length-1])
          if(pending.rowCount) return
        }
        return finish(db,authorized)
      })
    })
    const error=settled.find(item=>item.status==='rejected')
    if(error) {
      // 即使一条保存事务失败也要等待其他分支归还；只结算原批仍待核实的步骤。已推进时不能覆盖新断点。
      await store.transaction(binding,async db=>{
        await lock(db)
        const {rows}=await db.query(`SELECT step_no FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2
          AND step_no BETWEEN $3 AND $4 AND status_code=10 FOR UPDATE`,[employee,eventKey,step,step+jobs.length-1])
        if(!rows.length) return
        for(const row of rows) await settle(db,row.step_no-step)
        await settleRunStop(db,turn,rows[0].step_no,signal,'unconfirmed')
      })
      throw error.reason
    }
    const [saved]=settled.flatMap(item=>item.status==='fulfilled' && item.value?[item.value]:[])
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
  return {batch,decline,restore}
}
