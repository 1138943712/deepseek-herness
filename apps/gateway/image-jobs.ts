import {randomUUID} from 'node:crypto'
import type {PoolClient} from 'pg'
import type {Asset} from '../../packages/contracts/assets.ts'
import {Reason} from '../../packages/contracts/enums.ts'
import type {Store} from './store.ts'
import {sha256} from './image-builder.ts'

export interface Job {
  employee_id:string; task_id:string; execution_id:string; auth_version:number; version_no:number
  request_scope_code: number|null; aspect_ratio_code?:number; recovery?:boolean
  engine_code?:10|20; stage_code:10|20|30|40; execution_mode_code:10|20; input_type_code:10|20
  reference_asset_id:string|null; reference_sha256:string|null; request_text:string|null
  event_key:string; session_key:string; output_no:number; fingerprint:string; poll_count:number; archive_count:number
  progress:number; created_at:Date
}
export interface Attempt {
  attempt_id:string; provider_task_id:string|null; account_ref:string; node_ref:string
}
export const identity=(job:Job)=>[job.employee_id,job.task_id,job.execution_id]
const held='employee_id=$1 AND task_id=$2 AND execution_id=$3 AND lease_until>clock_timestamp()'

export const imageConcurrency=3

export async function claim(store:Store,immediateMockRecovery=false) {
  return (await claimImages(store,1,immediateMockRecovery))[0]
}

/** 按员工在同一短事务内分配空位。提交后等原单时仍占生成位，暂停人工核对不阻塞新单。 */
export function claimImages(store:Store,limit:number,immediateMockRecovery=false) {
  if(!Number.isInteger(limit) || limit<1 || limit>imageConcurrency) throw new RangeError('生图并发数越界')
  return store.reconcile(async(db,who,active)=>{
    await db.query('SELECT pg_advisory_xact_lock(746221,$1::int)',[who.employeeId])
    const {rows:[slots]}=await db.query<{held:number;generating:number}>(`SELECT
      count(*) FILTER (WHERE lease_until>statement_timestamp())::int AS held,
      count(*) FILTER (WHERE (stage_code=10 AND lease_until>statement_timestamp())
        OR stage_code=20 OR (stage_code=30 AND next_at IS NOT NULL))::int AS generating
      FROM app.image_task WHERE employee_id=$1 AND stage_code<>50 AND frozen_at IS NULL`,[who.employeeId])
    const jobs:Job[]=[]
    const available=Math.min(limit,imageConcurrency-slots.held)
    let generating=slots.generating
    while(jobs.length<available) {
      const job=await claimOne(db,who.employeeId,who.version,active,generating<imageConcurrency,immediateMockRecovery)
      if(!job) break
      jobs.push(job)
      if(job.stage_code===10) generating++
    }
    return jobs
  })
}

/** 只有数据库时钟决定领取权。20 的过期执行只能核对，不能再次获得提交权。 */
async function claimOne(db:PoolClient,employee:string,version:number,active:boolean,allowSubmit:boolean,immediateMockRecovery:boolean) {
  const leased=await db.query<Job>(`WITH candidate AS (
      SELECT task_id,version_no,(stage_code=40 AND next_at IS NULL) AS recovery FROM app.image_task t WHERE employee_id=$1 AND frozen_at IS NULL
        AND ((stage_code=10 AND $2 AND $6 AND auth_version=$3) OR stage_code IN(20,30,40))
        AND (lease_until IS NULL OR lease_until<=clock_timestamp())
        AND (next_at<=clock_timestamp() OR
          (stage_code=40 AND next_at IS NULL AND $2 AND auth_version=$3 AND archive_count>=6
            AND archive_recovery_count<3 AND created_at>clock_timestamp()-interval '90 minutes'
            AND (($5 AND execution_mode_code=10) OR updated_at<=clock_timestamp()-
              CASE archive_recovery_count WHEN 0 THEN interval '30 seconds'
                WHEN 1 THEN interval '2 minutes' ELSE interval '5 minutes' END)
            AND EXISTS (SELECT 1 FROM app.image_attempt a JOIN app.image_evidence e USING(employee_id,attempt_id)
              WHERE a.employee_id=$1 AND a.task_id=t.task_id GROUP BY a.provider_task_id
              HAVING count(*)=1 AND min(e.provider_task_id)=a.provider_task_id))
          OR (stage_code=30 AND result_code=30 AND next_at IS NULL
          AND EXISTS (SELECT 1 FROM app.image_attempt a JOIN app.image_evidence e USING(employee_id,attempt_id)
            WHERE a.employee_id=$1 AND a.task_id=t.task_id AND a.provider_task_id IS NULL AND e.created_at>t.updated_at)))
      ORDER BY next_at,task_id LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE app.image_task t SET execution_id=$4,
        archive_recovery_count=t.archive_recovery_count+c.recovery::int,lease_until=clock_timestamp()+interval '90 seconds'
      FROM candidate c WHERE t.employee_id=$1 AND t.task_id=c.task_id AND t.version_no=c.version_no RETURNING t.*,c.recovery`,
    [employee,active,version,randomUUID(),immediateMockRecovery,allowSubmit])
  return leased.rows[0]
}
export async function owns(db:PoolClient,job:Job) {
  return (await db.query('SELECT 1 FROM app.image_task WHERE '+held+' FOR UPDATE',identity(job))).rowCount===1
}

export async function endFailure(db:PoolClient,job:Job,reason:number) {
  const scope=await db.query("SELECT current_setting('app.reconcile',true)='1' AS disabled")
  if(scope.rows[0]?.disabled) {
    await db.query('SELECT app.fail_disabled_image($1,$2,$3)',[job.task_id,job.execution_id,reason])
    return
  }
  const result=await db.query('UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=$4 WHERE '+held,
    [...identity(job),reason])
  if(result.rowCount===1) await db.query('SELECT app.audit($1,70,30,$2,$3)',[job.execution_id,job.task_id,reason])
}
export async function schedule(db:PoolClient,job:Job,stage:30|40,unknown:boolean,seconds:number|null,progress:number) {
  const result=await db.query(`UPDATE app.image_task SET execution_id=NULL,lease_until=NULL,
      stage_code=$4,result_code=$5,next_at=clock_timestamp()+$6*interval '1 second',progress=greatest(progress,$7)
      WHERE `+held,[...identity(job),stage,unknown?30:null,seconds,Math.min(progress,99)])
  if(result.rowCount===1) await db.query('SELECT app.audit($1,70,$2,$3,$4)',
    [job.execution_id,unknown || seconds===null?40:10,job.task_id,seconds===null?Reason.Unavailable:null])
}

/** 提交连接失去租约后也允许追加最小证据。不触碰任务、用量或结果。 */
export async function evidence(store:Store,job:Job,attempt:string,providerId:string) {
  await store.reconcile(async(db,who)=>{
    if(who.employeeId!==job.employee_id) return
    // 先等接管者提交“暂停核对”，再让数据库产生证据时间。否则外键等待前生成的时间会漏掉唤醒。
    await db.query('SELECT 1 FROM app.image_attempt WHERE employee_id=$1 AND task_id=$2 AND attempt_id=$3 FOR KEY SHARE',
      [job.employee_id,job.task_id,attempt])
    await db.query(`INSERT INTO app.image_evidence(employee_id,attempt_id,provider_task_id,receipt_digest)
      SELECT employee_id,attempt_id,$4,$5 FROM app.image_attempt
      WHERE employee_id=$1 AND task_id=$2 AND attempt_id=$3 ON CONFLICT DO NOTHING`,
    [job.employee_id,job.task_id,attempt,providerId,sha256(JSON.stringify([attempt,providerId]))])
  })
}
export function resolveOrder(store:Store,job:Job,account:string,node:string) {
  return store.reconcile(async db=>{
    if(!await owns(db,job)) return
    const attempt=(await db.query<Attempt>(`SELECT attempt_id,account_ref,node_ref,provider_task_id
      FROM app.image_attempt WHERE employee_id=$1 AND task_id=$2 FOR UPDATE`,[job.employee_id,job.task_id])).rows[0]
    const ids=attempt && await db.query<{provider_task_id:string}>(`SELECT DISTINCT provider_task_id
      FROM app.image_evidence WHERE employee_id=$1 AND attempt_id=$2 LIMIT 2`,[job.employee_id,attempt.attempt_id])
    const id=ids?.rowCount===1?ids.rows[0].provider_task_id:undefined
    const stop=async()=>{await schedule(db,job,job.stage_code===40?40:30,job.stage_code!==40,null,job.progress)}
    if(!attempt || !id || account!==attempt.account_ref || node!==attempt.node_ref ||
       attempt.provider_task_id && id!==attempt.provider_task_id) return stop()
    if(!attempt.provider_task_id) {
      await db.query('SAVEPOINT associate')
      try {
        await db.query('UPDATE app.image_attempt SET provider_task_id=$3 WHERE employee_id=$1 AND attempt_id=$2',
          [job.employee_id,attempt.attempt_id,id])
      } catch(e) {
        if(typeof e!=='object'||!e||!('code' in e)||!['23505','23514'].includes(String(e.code))) throw e
        await db.query('ROLLBACK TO SAVEPOINT associate')
        return stop()
      }
    }
    return id
  })
}

export async function useCredits(db:PoolClient,job:Job,credits:number|null) {
  if(credits!==null) await db.query(`UPDATE app.image_attempt SET usage_data=jsonb_build_object('credits',$3::bigint)
    WHERE employee_id=$1 AND task_id=$2 AND usage_data IS NULL`,[job.employee_id,job.task_id,credits])
}

export async function complete(store:Store,job:Job,file:Asset) {
  await store.reconcile(async(db,who,active)=>{
    if(who.employeeId!==job.employee_id || !await owns(db,job)) return
    if(job.engine_code===20 && (!active || who.version!==job.auth_version)) return
    const detail=[file.assetId,file.publicId,file.sha256,file.byteSize,file.width,file.height]
    if(!active) {
      await db.query('SELECT app.archive_disabled_image($1,$2,$3,$4,$5,$6,$7,$8)',[job.task_id,job.execution_id,...detail])
      return
    }
    await db.query('INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [who.employeeId,...detail])
    const result=await db.query('UPDATE app.image_task SET stage_code=50,result_code=10,progress=100,output_asset_id=$4 WHERE '+held,
      [...identity(job),file.assetId])
    if(result.rowCount!==1) throw Error('归档权已过期')
    await db.query('SELECT app.audit($1,70,10,$2,NULL)',[job.execution_id,job.task_id])
  })
}
