import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import type { PoolClient } from 'pg'
import {fields,positive} from '../../packages/contracts/memory.ts'
import {ReviewStatus as State} from '../../packages/contracts/review-codes.ts'
import {validateEdit,type Candidate} from '../../packages/contracts/memory-rules.ts'
import {reviewCandidates} from './deepseek-memory.ts'
import {memoryStore,type EventKey} from './memory-store.ts'
import type {Binding,Store} from './store.ts'
import { measureModel } from './monitor-model.ts'

function validCandidate(x:unknown): x is Candidate {
  const strings=['excerpt','category','purpose','shop','product','platform','basisProduct']
  return fields(x,[...strings,'kindCode','topicCode','explicit','ruleText']) &&
    strings.every(k=>typeof x[k]==='string' && x[k].length<=2000) &&
    positive(x.topicCode) && positive(x.kindCode) && typeof x.explicit==='boolean' &&
    typeof x.ruleText==='string' && validateEdit(x.topicCode,x.ruleText)===x.ruleText
}

export async function queueReview(db:PoolClient,binding:Binding,event:EventKey,items:Candidate[]) {
  if(!items.length || !items.every(validCandidate)) throw Error('整理输入校验失败')
  await db.query(`INSERT INTO app.memory_review(employee_id,event_key,session_key,auth_version,
    status_code,payload,model_id,template_version) VALUES ($1,$2,$3,$4,10,$5,'deepseek-flash',1)`,
    [binding.employeeId,event.eventKey,event.sessionKey,binding.version,JSON.stringify(items)])
}

interface Task extends EventKey { attempts:number; payload:unknown }
function candidates(input:unknown) {
  if(!Array.isArray(input) || input.length>16 || !input.every(validCandidate)) return []
  return input
}

/** 网关仅消费自己绑定的员工。先持久登记尝试、释放连接，再等待外部复核。 */
export async function runReview(store:Store,binding:Binding,key:string,review=reviewCandidates) {
  const emp=binding.employeeId
  const requestId=randomUUID()
  const task=await store.transaction(binding,async db=>{
    await memoryStore(db,emp,requestId).lock()
    await db.query(`UPDATE app.memory_review SET status_code=50,payload=NULL,lease_until=NULL
      WHERE employee_id=$1 AND status_code IN (10,20) AND
        ((attempts>=3 AND lease_until<=now()) OR created_at<=now()-interval '24 hours')`,[emp])
    const {rows}=await db.query<Task>(`WITH first_job AS (
      SELECT event_key FROM app.memory_review WHERE employee_id=$1 AND status_code IN (10,20)
        AND auth_version=$2 ORDER BY created_at,event_key LIMIT 1 FOR UPDATE)
      UPDATE app.memory_review r SET status_code=20,attempts=attempts+1,lease_until=now()+interval '25 seconds'
      FROM first_job f WHERE r.employee_id=$1 AND r.event_key=f.event_key AND r.attempts<3
        AND r.model_id='deepseek-flash' AND r.template_version=1 AND (r.status_code=10 OR r.lease_until<=now())
      RETURNING r.event_key AS "eventKey",r.session_key AS "sessionKey",r.attempts,r.payload`,[emp,binding.version])
    const job=rows[0]
    if(job) await db.query(`INSERT INTO app.memory_usage(employee_id,event_key,attempt_no) VALUES ($1,$2,$3)`,
      [emp,job.eventKey,job.attempts])
    return job
  })
  if(!task) return false
  const result=await measureModel('deepseek-flash','review',task.attempts>1,
    ()=>review(key,candidates(task.payload)),value=>value.accepted!==null)
  await store.transaction(binding,async db=>{
    const memory=memoryStore(db,emp,requestId)
    await memory.lock()
    const ids=[emp,task.eventKey,task.attempts]
    await db.query(`UPDATE app.memory_usage SET input_tokens=$4,output_tokens=$5
      WHERE employee_id=$1 AND event_key=$2 AND attempt_no=$3`,[...ids,result.inputTokens,result.outputTokens])
    const {rows}=await db.query<{payload:unknown}>(`SELECT payload FROM app.memory_review
      WHERE employee_id=$1 AND event_key=$2 AND attempts=$3 AND auth_version=$4
      AND status_code=20 AND lease_until>now() FOR UPDATE`,[...ids,binding.version])
    if(!rows.length) return
    // 只从仍然有效的候选取值，复核过程中可能已编辑、删除或撤权。
    const allowed=candidates(rows[0].payload).filter(item=>result.accepted?.some(x=>
      x.topicCode===item.topicCode && x.excerpt===item.excerpt && x.ruleText===item.ruleText))
    for(const item of allowed) await memory.learn(task,item)
    const next = result.accepted===null ? (result.retryable && task.attempts<3 ? State.Pending : State.Failed)
      : allowed.length ? State.Done : State.Skipped
    await db.query(`UPDATE app.memory_review SET status_code=$4::smallint,lease_until=NULL,
      payload=CASE WHEN $4::smallint=10 THEN payload ELSE NULL END WHERE employee_id=$1 AND event_key=$2 AND attempts=$3`,
      [...ids,next])
  })
  return true
}

export function reviews(store:Store,key:string|undefined) {
  let active:Promise<void>|undefined
  async function processQueue() {
    if(!key) return
    const binding=await store.current()
    if(!binding) return
    for(let n=0;n<10 && await runReview(store,binding,key);n++) await wait(250)
  }
  function wake() {
    if(!active) active=processQueue().catch(()=>console.error('记忆复核中断，待核对租约'))
      .finally(()=>{active=undefined})
    return active
  }
  if(key) {
    setInterval(wake,5000).unref()
    void wake()
  }
  return {enabled:!!key,wake,settle:async()=>{if(active) await Promise.race([active,wait(2400)])}}
}
