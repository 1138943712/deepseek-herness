import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { setTimeout as wait } from 'node:timers/promises'
import { matchesUsage, positions, type PriorStep, type Attempt } from './team-attempts.ts'
import type { ChatProgress, TaskOperation } from '../../packages/contracts/chat-progress.ts'
import type { Reference } from '../../packages/contracts/memory.ts'
import { activeRevision, dispatch, persistStep, policyCurrent, settleRunStop, UnverifiedTask, RunPaused } from './agent-recovery.ts'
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
export type { PriorStep } from './team-attempts.ts'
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

  function position() {
    const value=lease && positions(lease)
    if(!value) throw new UnverifiedTask()
    return value
  }

  // 外层断点只记录分支序号。正文独立加密，重新领取执行权后仍按同一来源与模板读取。
  const fingerprint=(step:number,template:number,branch:string)=>
    digest('team-branch-v1',eventKey,String(step),String(template),branch)
  async function restore(logical:number,template:number,branch:string) {
    const layout=position()
    if(!lease || logical<1 || logical>=layout.step) throw new UnverifiedTask()
    const step=layout.number(logical)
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

  // reserve 为此批完成后仍然必需的模型请求数。未显式提供时不允许补发。
  async function batch<T>(previous:readonly PriorStep[],members:Member<T>[],
    combine:(values:T[],db:PoolClient,steps:number[])=>Promise<Decision>,reserve?:number,
    correct?:(offset:number,db:PoolClient,values:T[])=>Promise<Decision|undefined>,
    canRetry?:(done:ReadonlyMap<number,T>,count:number)=>boolean):Promise<string|undefined> {
    if(!lease || !policy) throw new UnverifiedTask()
    const layout=position()
    const {pending}=layout
    const step=lease.step
    const signature=digest('retry-v1',eventKey,lease.inputHash??'',JSON.stringify(previous),
      JSON.stringify(members.map(j=>[j.template,j.operation,j.branch??''])))
    if(previous.length+1!==layout.step || !members.length || members.length>5 ||
      pending && (reserve===undefined || pending.signature!==signature || pending.templates.length!==members.length ||
        pending.templates.some((v,i)=>v!==members[i].template))) throw new UnverifiedTask()
    const offsets=pending?.failed??members.map((_,i)=>i)
    const jobs=offsets.map(i=>members[i])
    const next=step+jobs.length
    if(next-1+(reserve??0)>policy.maxSteps) throw new UnverifiedTask()
    const started=jobs.map(job=>taskEvent(job.operation,10))
    const constraints=step===1?index:undefined
    const fixed=constraints?taskEvent(250):undefined
    let concurrency=jobs.length
    const retained=new Map<number,T>()
    signal.throwIfAborted()
    if(pending) {
      const delay=Math.max(0,pending.until-Date.now())
      if(delay>30000 || delay>=remaining()) throw new UnverifiedTask()
      if(delay) await wait(delay,undefined,{signal})
    }
    await turn.verifySource?.()
    await store.transaction(binding,async db=>{
      await lock(db)
      if(!await current(db) || !remaining()) throw new UnverifiedTask()
      if(jobs.length>1) {
        const {rows:[limit]}=await db.query('SELECT app.agent_parallel_limit() AS width')
        if(!Number.isSafeInteger(limit?.width) || limit.width<1 || limit.width>5) throw new UnverifiedTask()
        concurrency=Math.min(jobs.length,limit.width)
      }
      const {rows}=await db.query(`SELECT u.step_no,u.status_code,u.template_version,u.model_id,
          EXISTS(SELECT FROM app.work_steps($2) s WHERE s.step_no=u.step_no AND s.kind_code=90) AS refused
        FROM app.chat_usage u WHERE u.employee_id=$1 AND u.event_key=$2 ORDER BY u.step_no`,[employee,eventKey])
      if(rows.length!==step-1 || !matchesUsage(layout,previous,rows,chatModel)) throw new UnverifiedTask()
      if(pending) {
        // 无论当前进程是否重启，都从同一加密回执恢复成功项；缺一项则整批停止。
        for(const [i,member] of members.entries()) {
          if(offsets.includes(i)) continue
          const original=pending.start+i
          const hash=fingerprint(original,member.template,member.branch??String(member.operation))
          const value=await readBranch(db,turn,original,hash).catch(error=>{
            if(error instanceof Rejected) throw new UnverifiedTask()
            throw error
          })
          if(value===undefined) throw new UnverifiedTask()
          retained.set(i,value as T)
        }
      }
      for(const [offset,job] of jobs.entries())
        if(!await registerUsage(db,employee,eventKey,job.template,step+offset)) throw new UnverifiedTask()
      if(fixed) await recordAgentStep(db,eventKey,step,'constraints_saved')
      await dispatch(db,turn,step,fixed?[fixed,...started]:started,constraints)
      signal.throwIfAborted()
    })
    const replies:{result:TeamResult<T>;elapsed?:number}[]=[]
    async function settle(db:PoolClient,offset:number) {
      const {result,elapsed}=replies[offset]
      const position=step+offset
      await settleUsage(db,employee,eventKey,result,!result.failure,position)
      if(elapsed!==undefined) await recordAgentStep(db,eventKey,position,'model',elapsed)
      for(const {kind} of batchFailures(position,[result]).details) await recordAgentStep(db,eventKey,position,kind)
    }
    let stopped:ChatProgress[]|undefined
    async function finish(db:PoolClient,authorized:boolean) {
      const failed:number[]=[]
      for(const [offset,{result}] of replies.entries()) {
        if(result.failure) failed.push(offset)
        else retained.set(offsets[offset],result.value)
      }
      const blocked=!authorized || signal.aborted || !remaining()
      const events=jobs.map((job,i)=>taskEvent(job.operation,failed.includes(i)?30:20))
      // 一项未知即不能补发。重试本身失败后也不再分配请求，不占用只读工具的重试额度。
      if(!blocked && failed.length && !pending && lease?.attempts && policy && reserve!==undefined &&
        next-1+failed.length+reserve<=policy.maxSteps && failed.every(i=>{
          const r=replies[i].result
          return r.failure==='unavailable' && r.retryAfterMs!==undefined
        })) {
        const delay=Math.max(...failed.map(i=>replies[i].result.retryAfterMs!))
        const rest=remaining()-delay
        if(rest>0 && (!canRetry || canRetry(retained,failed.length))) {
          const attempt:Attempt={start:step,templates:jobs.map(j=>j.template),failed,signature,until:Date.now()+delay}
          const attempts=[...lease.attempts,attempt]
          for(const i of failed) await recordAgentStep(db,eventKey,step+i,'unavailable')
          events.push(taskEvent(390))
          await persistStep(db,turn,step,rest,{batchSize:jobs.length,events,attempts,
            waitMs:delay,checkpoint:lease.checkpoint??null})
          return {events,attempts,answer:undefined,checkpoint:lease.checkpoint}
        }
      }
      let decision:Decision|undefined
      if(!blocked && !failed.length)
        decision=await combine(members.map((_,i)=>retained.get(i)!),db,members.map((_,i)=>layout.number(previous.length+1+i)))
      if(!blocked && !pending && failed.length===1 && correct) {
        const {result}=replies[failed[0]]
        if(result.failure==='invalid_output' && result.diagnostic==='bad_reply' && result.correctable)
          decision=await correct(failed[0],db,[...retained.values()])
      }
      if(!decision) {
        const {stops}=batchFailures(step,replies.map(reply=>reply.result))
        const primary=blocked?undefined:stops[0]
        for(const branch of stops) if(branch!==primary) await recordAgentStep(db,eventKey,branch.step,branch.cause)
        // 终止时也按实际回执记录各角色，不能把同一批成功的协作稿全部显示为失败。
        if(!blocked) {
          const saved=await db.query(`UPDATE app.agent_run SET progress=progress || $5::jsonb
            WHERE employee_id=$1 AND event_key=$2 AND execution_id=$3 AND step_no=$4 AND stage_code=20`,
            [employee,eventKey,lease!.owner,step,JSON.stringify(events)])
          if(saved.rowCount===1) stopped=events
        }
        await settleRunStop(db,turn,primary?.step??step,signal,
          primary?.cause??(signal.aborted || !remaining()?'budget':!authorized?'stale':'unconfirmed'))
        return
      }
      const all=[...events,...decision.events??[]]
      signal.throwIfAborted()
      await persistStep(db,turn,step,remaining(),{...decision,batchSize:jobs.length,
        template:jobs[0].template,events:all})
      return {events:all,answer:decision.answer,checkpoint:decision.checkpoint,attempts:undefined}
    }
    const sends=jobs.map((job,i)=>new Send(String(step+i),job))
    const settled=await fanOut(sends,{concurrency},async(job,i)=>{
      const now=performance.now()
      let result:TeamResult<T>
      try {
        if(i>=concurrency) {
          signal.throwIfAborted()
          await turn.verifySource?.()
          await store.transaction(binding,async db=>{
            const active=await db.query(`SELECT 1 FROM app.agent_run WHERE employee_id=$1 AND event_key=$2
              AND execution_id=$3 AND stage_code=20 AND step_no=$4 AND recover_until>clock_timestamp()`,
              [employee,eventKey,lease!.owner,step])
            if(!active.rowCount || !await current(db) || !remaining()) throw new UnverifiedTask()
          })
        }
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
        if(authorized && !signal.aborted && !result.failure && (job.branch || members.length>1)) {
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
      for(const event of stopped??jobs.map(j=>taskEvent(j.operation,30))) progress?.(event)
      signal.throwIfAborted()
      throw Error('协作步骤未能核实，已停止后续请求。')
    }
    if(!saved.answer) {
      lease.step=next
      lease.checkpoint=saved.checkpoint
      if(saved.attempts) lease.attempts=saved.attempts
    }
    if(lease.paused) progress?.(taskEvent(400))
    for(const event of saved.events) progress?.(event)
    if(lease.paused) throw new RunPaused()
    if(saved.attempts) return batch(previous,members,combine,reserve,correct,canRetry)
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
  return {batch,decline,restore,position}
}
