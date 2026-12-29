import assert from 'node:assert/strict'
import { databaseVersion, docker, fingerprint, sql } from '../../scripts/pilot-backup.ts'

const [, ,project,path]=process.argv
assert.match(project,/^pilot-test-work-[a-f0-9]{20}$/u)
assert.match(path,/\/.local\/test-work\.[a-zA-Z0-9]+\/compose.yml$/u)
const prefix=['compose','-p',project,'-f',path]
const query=(statement:string)=>sql(prefix,statement)
const run=(file:string)=>docker(...prefix,'exec','-T','db','psql','-X','-qAt','-v','ON_ERROR_STOP=1',
  '-U','postgres','-d','pilot','-f','/opt/pilot/'+file+'.sql')
const migrate=()=>run('db/migrate')
const rollback=()=>run('db/rollback-work-records')
assert.equal(query("SELECT to_regnamespace('app') IS NULL"),'t')
migrate()
assert.equal(databaseVersion(prefix),22)
rollback()
rollback()
assert.equal(databaseVersion(prefix),21)
query(`INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES(101,repeat('a',64),repeat('1',64));
  INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
    VALUES(101,repeat('a',64),'deepseek-flash',26,10)`)
assert.throws(migrate)
assert.equal(databaseVersion(prefix),21)
query(`UPDATE app.chat_usage SET status_code=20,input_tokens=9,output_tokens=8;
  INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,
    stage_code,step_no,budget_ms,recover_until,config_version,checkpoint)
    VALUES (101,repeat('a',64),gen_random_uuid(),1,repeat('2',64),repeat('3',64),30,1,0,
      clock_timestamp()+interval '1 hour',1,'x')`)
assert.throws(migrate)
query(`UPDATE app.agent_run SET stage_code=40,checkpoint=NULL;
       CREATE TABLE app.agent_work(dummy integer)`)
assert.throws(migrate)
assert.equal(query("SELECT to_regclass('app.agent_branch') IS NULL AND to_regclass('app.agent_lesson') IS NULL"),'t')
query('DROP TABLE app.agent_work')
query("ALTER DATABASE pilot SET pilot.work_test='isolated'")
const v21=fingerprint(prefix)
migrate()
migrate()
assert.deepEqual(fingerprint(prefix,21),v21)
assert.equal(Object.keys(fingerprint(prefix)).length,Object.keys(v21).length+3)
rollback()
assert.deepEqual(fingerprint(prefix),v21)
migrate()
for(const [before,after] of [
  ['GRANT SELECT ON app.agent_work TO pilot_agent_admin','REVOKE SELECT ON app.agent_work FROM pilot_agent_admin'],
  ['ALTER TABLE app.agent_branch DISABLE ROW LEVEL SECURITY','ALTER TABLE app.agent_branch ENABLE ROW LEVEL SECURITY'],
  ['ALTER TABLE app.agent_run DISABLE TRIGGER work_removed','ALTER TABLE app.agent_run ENABLE TRIGGER work_removed'],
  ['ALTER TABLE app.agent_lesson ALTER COLUMN status_code SET DEFAULT 20','ALTER TABLE app.agent_lesson ALTER COLUMN status_code SET DEFAULT 10'],
  ["COMMENT ON COLUMN app.agent_lesson.status_code IS '20=确认'","COMMENT ON COLUMN app.agent_lesson.status_code IS '任务经验状态。10=待确认，20=生效，30=停用。默认 10，不能为空。'"],
]) {
  query(before)
  assert.throws(migrate)
  query(after)
}
migrate()
run('tests/database/work-records')
query(`INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES(101,repeat('b',64),repeat('1',64));
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no,input_tokens,output_tokens)
      VALUES(101,repeat('b',64),'deepseek-flash',34,20,1,8,2)`)
const before=fingerprint(prefix)
assert.throws(rollback)
assert.deepEqual(fingerprint(prefix),before)
assert.throws(()=>fingerprint(prefix,21))
console.log('PASS v22 空库、在途与中断保护、带原数据升降级、旧快照摘要、越权和约束偏差、已写入保护')
