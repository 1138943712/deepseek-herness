/** 仅供 scripts/test-work-db.sh 内网临时库，全部测试数据随事务回滚。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool } from 'pg'
import type { Turn } from '../../apps/gateway/chat-service.ts'
import { digest } from '../../apps/gateway/memory-store.ts'
import { changeLesson, createLesson, deleteWork, hasWork, latestWork, lessonRevision, listLessons, listWorks, readBranch,
  readWork, saveBranch, saveWork } from '../../apps/gateway/work-records.ts'
import { lessonOptions } from '../../packages/contracts/work-records.ts'

assert.ok(process.argv.includes('--isolated'))
const pool=new Pool({host:'db',user:'pilot_app',database:'pilot',max:1,
  password:readFileSync('/run/secrets/db_app','utf8').trim()})
const db=await pool.connect()
const a={employeeId:'101',version:1}
const b={employeeId:'102',version:1}
const sessionKey=digest(randomUUID())
const revision=digest('')
const asUser=async(employee:string)=>db.query("SELECT set_config('app.employee_id',$1,true)",[employee])
async function register(stage:10|20|30,parentId?:string) {
  const eventKey=digest(randomUUID()),owner=randomUUID(),marker=randomUUID(),inputHash=digest(randomUUID())
  const turn:Turn={binding:a,eventKey,sessionKey,text:'仅用于合成测试的机密需求',refs:[],omitHistory:true,
    lease:{marker,inputHash,revision,owner,step:1,remaining:10000,progress:[]}}
  await db.query('INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES(101,$1,$2)',[eventKey,sessionKey])
  await db.query(`INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,
      stage_code,step_no,budget_ms,execution_id,lease_until,recover_until,config_version,checkpoint,parent_work_id)
    VALUES(101,$1,$2,1,$3,$4,$5,1,10000,$6,
      CASE WHEN $6::uuid IS NOT NULL THEN clock_timestamp()+interval '1 hour' END,
      clock_timestamp()+interval '2 hours',1,'x',$7)`,
    [eventKey,marker,revision,inputHash,stage,stage===30?null:owner,parentId??null])
  return turn
}
async function deliver(turn:Turn) {
  const result=await db.query('UPDATE app.agent_run SET stage_code=40,checkpoint=NULL WHERE event_key=$1 AND stage_code=30',[turn.eventKey])
  assert.equal(result.rowCount,1)
}
try {
  const {rows:[check]}=await db.query("SELECT current_setting('pilot.work_test',true)='isolated' AND current_user='pilot_app' AS ok")
  assert.equal(check.ok,true)
  await db.query('BEGIN')
  await asUser(a.employeeId)
  const turn=await register(20),branch=digest('测试分支')
  await db.query(`INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    SELECT 101,$1,'deepseek-flash',26,10,i FROM generate_series(8,9) i`,[turn.eventKey])
  await assert.rejects(saveBranch(db,turn,8,branch,{answer:'未结算'}))
  await db.query('UPDATE app.chat_usage SET status_code=20,input_tokens=6,output_tokens=5 WHERE event_key=$1',[turn.eventKey])
  const value={answer:'测试分支已核实'}
  await saveBranch(db,turn,8,branch,value)
  assert.deepEqual(await readBranch(db,turn,8,branch),value)
  assert.equal(await readBranch(db,turn,8,digest('不同输入')),undefined)
  assert.equal(await readBranch(db,turn,9,branch),undefined)
  const {rows:[saved]}=await db.query('SELECT ciphertext FROM app.agent_branch')
  assert.equal(saved.ciphertext.includes(Buffer.from(value.answer)),false)
  // 即使密文的来源相同，也不能移动到另一个已结算步骤。恶意复制必须验证失败。
  await db.query(`INSERT INTO app.agent_branch(employee_id,event_key,step_no,auth_version,input_hash,expires_at,ciphertext)
    SELECT employee_id,event_key,9,auth_version,input_hash,expires_at,ciphertext FROM app.agent_branch WHERE step_no=8`)
  await assert.rejects(readBranch(db,turn,9,branch),{code:50301})
  await db.query('SAVEPOINT duplicate')
  await assert.rejects(saveBranch(db,turn,8,branch,{}),{code:'23505'})
  await db.query('ROLLBACK TO SAVEPOINT duplicate')
  await asUser(b.employeeId)
  assert.equal(await readBranch(db,turn,8,branch),undefined)
  assert.equal((await db.query('SELECT 1 FROM app.agent_branch')).rowCount,0)
  await asUser(a.employeeId)
  const owner=randomUUID()
  await db.query('UPDATE app.agent_run SET execution_id=$1,stage_code=10,step_no=10 WHERE event_key=$2',[owner,turn.eventKey])
  assert.equal(await readBranch(db,turn,8,branch),undefined)
  assert.ok(turn.lease)
  turn.lease.owner=owner
  assert.deepEqual(await readBranch(db,turn,8,branch),value)
  await db.query('UPDATE app.agent_run SET stage_code=30,execution_id=NULL,lease_until=NULL WHERE event_key=$1',[turn.eventKey])
  assert.equal((await db.query('SELECT 1 FROM app.agent_branch')).rowCount,0)
  const root=await saveWork(db,turn,'合成测试结果')
  assert.equal(await readWork(db,a,root),undefined)
  await deliver(turn)
  assert.equal((await readWork(db,a,root))?.answer,'合成测试结果')
  assert.equal((await latestWork(db,a,sessionKey,undefined,undefined,revision))?.id,root)
  const {rows:[work]}=await db.query('SELECT ciphertext FROM app.agent_work WHERE id=$1',[root])
  assert.equal(work.ciphertext.includes(Buffer.from(turn.text)),false)
  const edit=await register(30,root)
  const newVersion=await saveWork(db,edit,'新结果',root,'合成新需求')
  await deliver(edit)
  assert.equal((await latestWork(db,a,sessionKey,1,undefined,revision))?.id,root)
  assert.equal((await latestWork(db,a,sessionKey,2,undefined,revision))?.id,newVersion)
  assert.equal(await latestWork(db,a,sessionKey,1,undefined,digest('已变化')),undefined)
  assert.deepEqual(await listWorks(db,a,4,1),{list:[],pageSize:1,pageNum:4,total:2})
  await assert.rejects(createLesson(db,a,root,'请求越权'))
  await assert.rejects(createLesson(db,a,root,lessonOptions[0],lessonOptions[1]))
  const lesson=await createLesson(db,a,root,lessonOptions[0])
  assert.equal(await lessonRevision(db,a.employeeId),'')
  // 执行中的调用保持原单待结算。经验变更只立即清空未发送和待交付断点。
  const stale=await register(10),inFlight=await register(20)
  const stage=async(t:Turn)=>(await db.query('SELECT stage_code FROM app.agent_run WHERE event_key=$1',[t.eventKey])).rows[0].stage_code
  await changeLesson(db,a,lesson.id,lesson.versionNo,'enable')
  assert.equal(await stage(stale),80)
  assert.equal(await stage(inFlight),20)
  assert.notEqual(await lessonRevision(db,a.employeeId),'')
  await changeLesson(db,a,lesson.id,2,'disable')
  assert.equal(await lessonRevision(db,a.employeeId),'')
  const other=await register(10)
  assert.equal(await latestWork(db,a,sessionKey,undefined,undefined,revision),undefined)
  const queued=await register(10,newVersion),running=await register(20,root),pending=await register(30,root)
  await saveWork(db,pending,'新草稿',root)
  await asUser(b.employeeId)
  assert.equal(await readWork(db,a,root),undefined)
  assert.equal(await deleteWork(db,b,root),false)
  assert.equal((await listWorks(db,b)).total,0)
  await asUser(a.employeeId)
  assert.ok(await deleteWork(db,a,root))
  assert.equal(await hasWork(db,a,newVersion),false)
  assert.deepEqual(await listLessons(db,a),[])
  assert.equal(await stage(queued),80)
  assert.equal(await stage(pending),80)
  assert.equal(await stage(running),20)
  assert.equal(await stage(other),10)
  assert.equal((await listWorks(db,a)).total,0)
  assert.equal((await db.query('SELECT 1 FROM app.chat_usage WHERE event_key=$1',[turn.eventKey])).rowCount,2)
  console.log('PASS 本人分支结算、接管、密文隔离、防重放、版本链、失效、按引用撤销和经验候选保护')
} finally {
  await db.query('ROLLBACK')
  db.release()
  await pool.end()
}
