/** 只为本机双账号试点创建离线恢复点。无覆盖或原地恢复入口。 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { readPolicy } from '../apps/gateway/image-policy.ts'

export const primary = 'dsh-enterprise-pilot'
// 恢复与复查使用受控的固定批次，不随运行时开关或当前额度版本改变。
export const pilotBatch = 'b74e82d1-358d-48ec-918e-923b7e246a70'
export const selfBatch = '87c432dc-4b70-48e3-8c1b-39fdf8fe229d'
export const volumes = ['home-a','home-b','assets-a','assets-b','ledger-a','ledger-b'] as const
const services = ['portal','entry-a','entry-b','worker','web-a','web-b']
const secrets = ['db_admin','db_app','db_worker','test-account-root','memory_a','memory_b','login_a','login_b','deepseek.env','grsai.env']
const agentSecrets = ['login_admin','db_agent_admin']
const storage = '.local/checkpoints'
const receipts = '.local/checkpoint-receipts'
const digest = (data:Buffer|string) => createHash('sha256').update(data).digest('hex')
export function check(ok:unknown, about:string):asserts ok {
  if (!ok) throw Error(about)
}
export function execute(command:string, args:string[], input?:Buffer|string, cwd=process.cwd()) {
  // 不传播子进程的回显、SQL、明文凭据或原始请求。
  const r=spawnSync(command,args,{cwd,input,timeout:180000,maxBuffer:96*1024*1024,stdio:['pipe','pipe','pipe']})
  check(!r.error && r.status===0,command+' '+(command==='docker' ? args[0] : '')+' 未完成，退出码 '+String(r.status))
  return r.stdout
}
export const docker=(...args:string[])=>execute('docker',args).toString().trim()
export const live=['compose','-p',primary,'-f','compose.yaml']
const query=['exec','-T','db','psql','-X','-qAt','-U','postgres','-d','pilot','-v','ON_ERROR_STOP=1','-c']
export const sql=(prefix:string[],statement:string)=>docker(...prefix,...query,statement)
function secure(path:string,dir=false) {
  const stat=lstatSync(path)
  check((dir ? stat.isDirectory() : stat.isFile() && stat.nlink===1) && stat.uid===process.getuid?.() &&
    !(stat.mode&0o077),'私有目录或文件状态不安全')
}
function config() {
  secure('.local/enterprise',true)
  const result:Record<string,string>={}
  const files = existsSync('.local/enterprise/test-password') ? [...secrets, 'test-password'] : secrets
  for(const name of [...files, ...agentSecrets]) {
    const path='.local/enterprise/'+name
    secure(path)
    result[name]=digest(readFileSync(path))
  }
  check(readPolicy('.local/enterprise/grsai.env').mode===10,'必须先关闭真实生图')
  check(parseEnv(readFileSync('.local/enterprise/deepseek.env','utf8')).DEEPSEEK_MEMORY_ENABLED!==undefined,'缺少复核配置')
  return result
}
export function databaseVersion(prefix:string[]) {
  const state=sql(prefix,`SELECT string_agg(version_no::text,',' ORDER BY version_no),
    to_regclass('app.chat_usage') IS NOT NULL,
    EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.image_task'::regclass
      AND attname='request_scope_code' AND NOT attisdropped),
    to_regprocedure('app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer)') IS NOT NULL,
    EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.image_task'::regclass
      AND attname='reviewed_at' AND NOT attisdropped),
    EXISTS(SELECT FROM pg_attribute WHERE attrelid=to_regclass('app.chat_usage')
      AND attname='step_no' AND NOT attisdropped),
    (to_regclass('app.image_reference') IS NOT NULL)::int +
    (to_regclass('app.image_quality') IS NOT NULL)::int +
    (SELECT count(*) FROM pg_attribute WHERE attrelid='app.image_task'::regclass
      AND attname IN ('aspect_ratio_code','archive_recovery_count') AND NOT attisdropped),
    EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.image_task'::regclass
      AND attname='engine_code' AND NOT attisdropped)
    FROM app.schema_migration`)
  if(state==='1,2,3,4,5|f|f|f|f|f|0|f')return 5
  if(state==='1,2,3,4,5,6|t|f|f|f|f|0|f')return 6
  if(state==='1,2,3,4,5,6,7|t|t|f|f|f|0|f')return 7
  if(state==='1,2,3,4,5,6,7,8|t|t|t|f|f|0|f')return 8
  if(state==='1,2,3,4,5,6,7,8,9|t|t|t|t|f|0|f')return 9
  if(state==='1,2,3,4,5,6,7,8,9,10|t|t|t|t|t|0|f')return 10
  if(state==='1,2,3,4,5,6,7,8,9,10,11|t|t|t|t|t|4|f')return 11
  if(state==='1,2,3,4,5,6,7,8,9,10,11,12|t|t|t|t|t|4|t')return 12
  const version=[13,14,15,16,17,18,19,20,21,22,23,24,25,26,27].find(n=>
    state===Array.from({length:n},(_,i)=>i+1).join(',')+'|t|t|t|t|t|4|t')
  check(version!==undefined &&
    sql(prefix,"SELECT to_regclass('app.agent_settings') IS NOT NULL AND to_regclass('app.agent_admin_audit') IS NOT NULL")==='t',
    '迁移历史或业务对象不匹配')
  if(version>=14)check(sql(prefix,"SELECT to_regclass('app.agent_run') IS NOT NULL")==='t','缺少 Agent 断点表')
  if(version>=15)check(sql(prefix,`SELECT to_regclass('app.agent_policy') IS NOT NULL AND to_regclass('app.agent_step_event') IS NOT NULL
    AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_run'::regclass AND attname='task_sources' AND NOT attisdropped)`)==='t',
    '缺少 Agent 策略、步骤事件或任务来源')
  if(version>=16)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_index WHERE indexrelid='app.ux_chat_usage_pending'::regclass
      AND indrelid='app.chat_usage'::regclass AND indisunique AND indisvalid
      AND pg_get_expr(indpred,indrelid)='((status_code = 10) AND (template_version <> ALL (ARRAY[22, 23, 24, 26, 27])))')
    AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass AND conname='ck_chat_usage_team_step' AND convalidated)
    AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='app.chat_usage'::regclass AND tgname='chat_batch_guard'
      AND tgfoid='app.guard_chat_batch()'::regprocedure AND tgenabled='O')`)==='t','缺少协作登记或批次隔离保护')
  if(version>=17)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_constraint
      WHERE conrelid='app.agent_step_event'::regclass AND conname='ck_agent_step_kind' AND convalidated
      AND pg_get_expr(conbin,conrelid)='(kind_code = ANY (ARRAY[10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250${version>=18?', 260, 270, 280, 290':''}]))')
    AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass AND attname='kind_code'
      AND col_description(attrelid,attnum) LIKE '%170=工具回执结构异常%250=本地完成%')
    AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass AND attname='template_version'
      AND col_description(attrelid,attnum) LIKE '%29=协作决策%')`)==='t','协作诊断约束或模板注释不匹配')
  if(version>=18)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_constraint
      WHERE conrelid='app.chat_usage'::regclass AND conname='ck_chat_usage_quality_step' AND convalidated
      AND pg_get_expr(conbin,conrelid)='${version>=22
        ?'((template_version <> ALL (ARRAY[30, 34])) OR ((step_no >= 1) AND (step_no <= '+(version>=27?32:12)+')))'
        :'((template_version <> 30) OR (step_no = ANY (ARRAY[2, 4'+(version>=21?', 5, 6, 7':'')+'])))'}')
    AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass AND attname='kind_code'
      AND col_description(attrelid,attnum) LIKE '%260=已保存任务约束，270=答案校验通过，280=答案校验修正，290=答案需要澄清。无默认值，不能为空。')
    AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass AND attname='template_version'
      AND col_description(attrelid,attnum) LIKE '%29=协作决策，30=最终答案校验${version>=22?'，31=批量生图意图，32=批量生图决策，33=以图生图决策，34=动态规划':''}${version>=24?'，35=只读工具选择，36=工具结果核对':''}。')`)==='t','答案校验步骤、事件或模板注释不匹配')
  if(version>=19)check(sql(prefix,`SELECT
    (SELECT count(*) FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass
      AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef AND col_description(attrelid,attnum) IS NOT NULL
      AND ((attname IN ('cache_hit_tokens','cache_miss_tokens') AND atttypid='integer'::regtype)
        OR (attname='price_version' AND atttypid='smallint'::regtype
          AND col_description(attrelid,attnum) LIKE '%10=2026-12-29 空闲，20=2026-12-29 高峰%')
        OR (attname='estimated_cost' AND format_type(atttypid,atttypmod)='numeric(20,10)')
        OR (attname='provider_request_id' AND format_type(atttypid,atttypmod)='character varying(128)')
        OR (attname='billing_request_id' AND atttypid='uuid'::regtype)))=6
    AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
      AND conname='ck_chat_usage_price_version' AND convalidated
      AND pg_get_expr(conbin,conrelid)='(price_version = ANY (ARRAY[10, 20]))')
    AND has_function_privilege('pilot_agent_admin','app.agent_cost_summary()','EXECUTE')
    AND NOT EXISTS(SELECT FROM unnest(ARRAY['pilot_app','pilot_worker','pilot_agent_admin']) actor
      WHERE has_function_privilege(actor,'app.reconcile_chat_cost(text,integer,integer,numeric)','EXECUTE')
      OR has_column_privilege(actor,'app.chat_usage','cost','UPDATE')
      OR has_column_privilege(actor,'app.chat_usage','provider_request_id','SELECT'))`)==='t',
    '计费字段、价格版本或对账权限不匹配')
  if(version>=20)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_attribute
      WHERE attrelid='app.agent_step_event'::regclass AND attname='delivery_reason_code'
      AND atttypid='smallint'::regtype AND NOT attnotnull AND NOT atthasdef
      AND col_description(attrelid,attnum) LIKE '%10=模型请求澄清%70=结构化结果不完整%')
    AND (SELECT count(*) FROM pg_constraint WHERE conrelid='app.agent_step_event'::regclass
      AND contype='c' AND convalidated AND conenforced AND (
         (conname='ck_agent_delivery_reason' AND pg_get_expr(conbin,conrelid)='(delivery_reason_code = ANY (ARRAY[10, 20, 30, 40, 50, 60, 70]))')
      OR (conname='ck_agent_delivery_kind' AND pg_get_expr(conbin,conrelid)='((delivery_reason_code IS NULL) OR (kind_code = 290))')))=2
    AND has_column_privilege('pilot_app','app.agent_step_event','delivery_reason_code','INSERT')
    AND has_function_privilege('pilot_agent_admin','app.agent_delivery_summary()','EXECUTE')
    AND NOT has_function_privilege('pilot_app','app.agent_delivery_summary()','EXECUTE')
    AND NOT has_function_privilege('pilot_worker','app.agent_delivery_summary()','EXECUTE')
    AND NOT has_any_column_privilege('pilot_agent_admin','app.agent_step_event','SELECT,INSERT,UPDATE')`)==='t',
    '文字协作交付原因、事件约束或汇总权限不匹配')
  if(version>=21)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.image_task'::regclass
           AND conname='ck_image_task_versions' AND convalidated AND conenforced
           AND pg_get_expr(conbin,conrelid)='((auth_version > 0) AND (version_no > 0) AND ((output_no >= 1) AND (output_no <= 5)))')
    AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
      AND conname='ck_chat_usage_team_step' AND convalidated AND conenforced
      AND (${version}<23 OR obj_description(oid,'pg_constraint')=
        '仅限制待核实请求。22/23/24 清单处理可用步骤 2 至 11，26 起草可用步骤 1 至 ${version>=27?32:12}，27 风险评估可用步骤 2 至 4。每次重试独立登记，保留历史终态。')
      AND regexp_replace(pg_get_expr(conbin,conrelid),'[[:space:]]+',' ','g')=
      '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= ${version>=23?11:6})) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= ${version>=27?32:version>=22?12:5})) WHEN (template_version = 27) THEN ${version>=23?'((step_no >= 2) AND (step_no <= 4))':'(step_no = 2)'} ELSE true END)')`)==='t','Send 分支序号约束不匹配')
  if(version>=22)check(sql(prefix,`SELECT
    (SELECT count(*) FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid
      WHERE c.relnamespace='app'::regnamespace AND c.relname IN ('agent_branch','agent_work','agent_lesson')
        AND c.relrowsecurity AND c.relowner='pilot_owner'::regrole AND p.polname IN ('branch_owner','work_owner','lesson_owner')
        AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL
        AND NOT has_any_column_privilege('pilot_agent_admin',c.oid,'SELECT,INSERT,UPDATE')
        AND NOT has_any_column_privilege('pilot_worker',c.oid,'SELECT,INSERT,UPDATE'))=3
    AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.agent_run'::regclass
        AND conname='fk_agent_run_parent_work' AND convalidated AND conenforced AND confrelid='app.agent_work'::regclass)
    AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.agent_lesson'::regclass
        AND conname='ck_agent_lesson_status' AND convalidated AND conenforced
        AND pg_get_expr(conbin,conrelid)='(status_code = ANY (ARRAY[10, 20, 30]))')
    AND (SELECT count(*) FROM pg_trigger WHERE tgrelid='app.agent_run'::regclass AND tgenabled='O'
        AND tgname IN ('run_data_clear','work_removed'))=2
    AND has_function_privilege('pilot_app','app.work_steps(text)','EXECUTE')
    AND NOT has_function_privilege('pilot_agent_admin','app.work_steps(text)','EXECUTE')`)==='t',
    '分支、项目、任务经验或本人步骤权限不匹配')
  if(version>=24)check(sql(prefix,`SELECT
    EXISTS(SELECT FROM pg_class WHERE oid='app.agent_connector_policy'::regclass
      AND relowner='pilot_owner'::regrole AND relrowsecurity)
    AND NOT EXISTS(SELECT FROM unnest(ARRAY['pilot_app','pilot_agent_admin','pilot_worker']) r
      WHERE has_any_column_privilege(r,'app.agent_connector_policy','SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r,'app.agent_connector_policy','DELETE,TRUNCATE,TRIGGER'))
    AND has_function_privilege('pilot_app','app.agent_connector_permitted(integer,text,text,integer,integer)','EXECUTE')
    AND NOT has_function_privilege('pilot_app','app.agent_connector_save(uuid,integer,text,text[])','EXECUTE')`)==='t',
    '外接工具权限不匹配')
  if(version>=25)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_proc
      WHERE oid='app.guard_work_parent()'::regprocedure AND NOT prosecdef AND proowner='pilot_owner'::regrole
      AND prosrc LIKE '%current_setting(''app.selected_work'',true)=NEW.event_key||''/''||NEW.parent_id::text%')`)==='t',
    '未核实项目续作的消息与来源版本绑定')
  if(version>=26)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_trigger
      WHERE tgrelid='app.chat_usage'::regclass AND tgenabled='O' AND tgname='agent_budget_guard' AND tgtype=7
      AND tgfoid='app.guard_agent_budget()'::regprocedure AND pg_get_triggerdef(oid) LIKE '%WHEN ((new.status_code = 10))%')
    AND EXISTS(SELECT FROM pg_class WHERE oid='app.agent_budget'::regclass AND relrowsecurity AND relowner='pilot_owner'::regrole)
    AND NOT EXISTS(SELECT FROM unnest(ARRAY['pilot_agent_admin','pilot_worker','pilot_app']) r
      WHERE has_any_column_privilege(r,'app.agent_budget','SELECT,INSERT,UPDATE,REFERENCES')
         OR has_table_privilege(r,'app.agent_budget','DELETE,TRUNCATE,TRIGGER'))
    AND has_function_privilege('pilot_app','app.agent_parallel_limit()','EXECUTE')
    AND has_function_privilege('pilot_agent_admin','app.agent_budget_save(uuid,integer,numeric,numeric,integer)','EXECUTE')`)==='t','金额预占或授权异常')
  if(version>=27)check(sql(prefix,`SELECT EXISTS(SELECT FROM pg_class WHERE oid='app.agent_limits'::regclass
    AND relowner='pilot_owner'::regrole AND relrowsecurity)
    AND NOT EXISTS(SELECT FROM unnest(ARRAY['pilot_agent_admin','pilot_app','pilot_worker']) r
      WHERE has_any_column_privilege(r,'app.agent_limits','SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(r,'app.agent_limits','DELETE,TRUNCATE,TRIGGER'))
    AND has_function_privilege('pilot_agent_admin','app.agent_limits_snapshot()','EXECUTE')
    AND has_function_privilege('pilot_app','app.agent_run_limits()','EXECUTE')
    AND (SELECT count(*) FROM pg_constraint WHERE conrelid IN ('app.agent_run'::regclass,'app.agent_step_event'::regclass,
        'app.agent_policy'::regclass,'app.chat_usage'::regclass) AND convalidated AND conenforced
      AND pg_get_expr(conbin,conrelid) IN ('((step_no >= 1) AND (step_no <= 32))','((max_steps >= 1) AND (max_steps <= 32))'))=4`)==='t',
    '分级步数、角色权限或计量约束不符')
  return version
}

// 试点库较小。每个表对完整行排序后在库内归并，仅导出总数和摘要。防止只比较行数遗漏替换与撤权。
export function fingerprint(prefix:string[],snapshotVersion?:number) {
  const version=databaseVersion(prefix)
  const target=snapshotVersion??version
  check(Number.isInteger(target)&&target>=5&&target<=version,'恢复点版本不兼容')
  const emptyCost='cache_hit_tokens IS NULL AND cache_miss_tokens IS NULL AND price_version IS NULL AND '+
    'estimated_cost IS NULL AND provider_request_id IS NULL AND billing_request_id IS NULL'
  if(target<22 && version>=22)check(sql(prefix,`SELECT
    NOT EXISTS(SELECT FROM app.agent_run WHERE parent_work_id IS NOT NULL) AND
    NOT EXISTS(SELECT FROM app.chat_usage WHERE template_version=34 OR (template_version=26 AND step_no>5)
      OR (template_version=30 AND step_no NOT IN (2,4,5,6,7)))`)==='t',
    '已有项目来源或新协作步骤，请使用 v22 或更新的恢复点')
  if(target<21 && version>=21)check(sql(prefix,
    'SELECT NOT EXISTS(SELECT FROM app.image_task WHERE output_no>1) AND NOT EXISTS(SELECT FROM app.chat_usage WHERE template_version=30 AND step_no>4)')==='t',
    '已有多图或扩展终审记录，请使用 v21 或更新的恢复点')
  if(target<20 && version>=20)check(sql(prefix,
    'SELECT NOT EXISTS(SELECT FROM app.agent_step_event WHERE delivery_reason_code IS NOT NULL)')==='t',
    '已有文字协作未交付原因，请使用 v20 或更新的恢复点')
  if(target<19 && version>=19)check(sql(prefix,'SELECT NOT EXISTS(SELECT FROM app.chat_usage WHERE NOT ('+emptyCost+'))')==='t',
    '已有计费明细或对账编号，请使用 v19 或更新的恢复点')
  if(target<18 && version>=18)check(sql(prefix,`SELECT
    NOT EXISTS(SELECT FROM app.chat_usage WHERE template_version=30) AND
    NOT EXISTS(SELECT FROM app.agent_step_event WHERE kind_code IN (260,270,280,290))`)==='t',
    '已有任务约束或答案校验记录，请使用 v18 或更新的恢复点')
  const tables=['schema_migration','employee_binding','asset','asset_check','audit_event',
    'memory_event','memory_evidence','memory_review','memory_usage','memory_use','memory_version','memory_withdrawal',
    'image_attempt','image_task','image_evidence','image_quota']
  if(version>=6)tables.push('chat_usage')
  if(version>=11)tables.push('image_reference','image_quality')
  if(version>=14)tables.push('agent_run')
  if(version>=15)tables.push('agent_policy','agent_step_event')
  if(version>=27)tables.push('agent_limits')
  if(version>=26)tables.push('agent_budget')
  if(version>=24)tables.push('agent_connector_policy')
  if(version>=22)tables.push('agent_branch','agent_work','agent_lesson')
  if(version>=13)tables.push('agent_settings','agent_admin_audit')
  // 与旧恢复点比较时，仅省略旧数据升级后补入的默认值，保留新增步骤和自助请求。
  const statements=tables.map(table=>{
    let row='to_jsonb(t)'
    if(table==='agent_step_event' && version>=20 && target<20)
      row="CASE WHEN t.delivery_reason_code IS NULL THEN to_jsonb(t)-'delivery_reason_code' ELSE to_jsonb(t) END"
    if(table==='agent_run' && version>=15 && target<15)
      row="CASE WHEN t.task_sources IS NULL THEN to_jsonb(t)-'task_sources' ELSE to_jsonb(t) END"
    if(table==='agent_run' && version>=22 && target<22)
      row="CASE WHEN t.parent_work_id IS NULL THEN ("+row+")-'parent_work_id' ELSE to_jsonb(t) END"
    if(table==='chat_usage' && version>=10 && target<10)
      row="CASE WHEN t.step_no=1 THEN to_jsonb(t)-'step_no' ELSE to_jsonb(t) END"
    if(table==='chat_usage' && version>=19 && target<19)
      row="CASE WHEN "+emptyCost+" THEN ("+row+")-ARRAY['cache_hit_tokens','cache_miss_tokens','price_version',"+
        "'estimated_cost','provider_request_id','billing_request_id']::text[] ELSE to_jsonb(t) END"
    if(table==='image_task' && version>=9 && target<9)
      row="CASE WHEN t.reviewed_at IS NULL THEN to_jsonb(t)-'reviewed_at' ELSE to_jsonb(t) END"
    if(table==='image_task' && version>=7 && target<7)
      row="CASE WHEN t.request_scope_code IS NULL THEN ("+row+")-'request_scope_code' ELSE "+row+" END"
    if(table==='image_task' && version>=11 && target<11)
      row="CASE WHEN t.aspect_ratio_code=10 AND t.archive_recovery_count=0 THEN ("+row+")-'aspect_ratio_code'-'archive_recovery_count' ELSE "+row+" END"
    if(table==='image_task' && version>=12 && target<12)
      row="CASE WHEN t.engine_code=10 THEN ("+row+")-'engine_code' ELSE "+row+" END"
    return "SELECT '"+table+"',count(*),encode(sha256(convert_to("+
      "coalesce(jsonb_agg("+row+" ORDER BY "+row+"),'[]'::jsonb)::text,'UTF8')),'hex') FROM app."+table+" t"+
      (table==='schema_migration'?' WHERE t.version_no<='+target:'')
  })
  const lines=sql(prefix,"SET timezone='UTC';"+statements.join(' UNION ALL ')).split('\n').sort()
  check(lines.length===tables.length,'业务表不完整')
  const result=Object.fromEntries(lines.map(line=>{
    const [name,count,sha]=line.split('|')
    check(tables.includes(name)&&/^\d+$/.test(count)&&/^[a-f0-9]{64}$/.test(sha),'快照校验异常')
    return [name,{count:Number(count),sha}]
  })) as Record<string,{count:number;sha:string}>
  if(target<27 && version>=27) {
    check(!result.agent_limits.count && sql(prefix,`SELECT NOT EXISTS(SELECT FROM app.agent_policy WHERE max_steps>12)
      AND NOT EXISTS(SELECT FROM app.chat_usage WHERE step_no>12) AND NOT EXISTS(SELECT FROM app.agent_run WHERE step_no>12)
      AND NOT EXISTS(SELECT FROM app.agent_step_event WHERE step_no>12)`)==='t','存在长任务或分级配置，需 v27 或更新的恢复点')
    delete result.agent_limits
  }
  if(target<26 && version>=26) {
    check(!result.agent_budget.count,'已配置金额或并发上限，需 v26 或更新的恢复点')
    delete result.agent_budget
  }
  if(target<25 && version>=25)check(sql(prefix,`SELECT NOT EXISTS(
    SELECT FROM app.agent_work w JOIN app.agent_work p ON p.employee_id=w.employee_id AND p.id=w.parent_id
      JOIN app.memory_event e ON e.employee_id=p.employee_id AND e.event_key=p.event_key
      JOIN app.memory_event n ON n.employee_id=w.employee_id AND n.event_key=w.event_key
      WHERE e.session_key<>n.session_key)`)==='t','已有跨会话版本，需 v25 或更新的恢复点')
  if(target<24 && version>=24) {
    check(!result.agent_connector_policy.count && sql(prefix,
      'SELECT NOT EXISTS(SELECT FROM app.chat_usage WHERE template_version IN (35,36))')==='t',
      '存在外接工具授权或用量，请使用 v24 或更新的恢复点')
    delete result.agent_connector_policy
  }
  if(target<22 && version>=22) {
    check(!result.agent_branch.count && !result.agent_work.count && !result.agent_lesson.count,
      '已有分支断点、项目或任务经验，请使用 v22 或更新的恢复点')
    delete result.agent_branch
    delete result.agent_work
    delete result.agent_lesson
  }
  if(target<15 && version>=15) {
    check(result.agent_step_event.count===0 && result.agent_policy.count===1 &&
      sql(prefix,`SELECT max_steps=8 AND budget_ms=90000 AND request_timeout_ms=45000 AND max_tokens=4096 AND
        max_corrections=1 AND max_replans=2 AND read_retries=2 AND memory_enabled AND disabled_tools='{}' AND
        config_version=(SELECT config_version FROM app.agent_settings) AND NOT EXISTS(SELECT FROM app.agent_run WHERE task_sources IS NOT NULL)
        FROM app.agent_policy`)==='t','已有新策略、任务来源或步骤记录，禁止使用早于 v15 的快照恢复')
    delete result.agent_policy
    delete result.agent_step_event
  }
  if(target<14 && version>=14) {
    check(result.agent_run.count===0,'已有 Agent 执行记录，请使用新恢复点')
    delete result.agent_run
  }
  if(target<13 && version>=13) {
    check(result.agent_admin_audit.count===0 && result.agent_settings.count===1 &&
      sql(prefix,'SELECT recovery_hours=24 AND config_version=1 FROM app.agent_settings WHERE singleton=1')==='t',
      '已有管理操作或配置变更，禁止使用早于 v13 的快照恢复')
    delete result.agent_admin_audit
    delete result.agent_settings
  }
  if(target<11 && version>=11) {
    check(!result.image_reference.count && !result.image_quality.count,'已有附加参考图或质检，禁止使用早于 v11 的快照恢复')
    delete result.image_reference
    delete result.image_quality
  }
  if(target===5 && version>=6) {
    check(result.chat_usage.count===0,'已有普通对话尝试，禁止用 v5 快照恢复')
    delete result.chat_usage
  }
  return result
}
export function idle(prefix:string[]) {
  const version=databaseVersion(prefix)
  const status=sql(prefix,`SELECT current_setting('server_version_num')::int/10000=18
    ${version>=6?'AND NOT EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)':''}
    ${version>=14?'AND NOT EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))':''}
    ${version>=11?'AND NOT EXISTS(SELECT FROM app.image_quality WHERE status_code IN (10,20))':''}
    AND (SELECT count(*) FROM app.employee_binding WHERE (employee_id,slot_code) IN ((101,10),(102,20)))=2
    AND NOT EXISTS(SELECT FROM app.image_task t WHERE stage_code<>50
      ${version>=9?'AND (t.reviewed_at IS NULL OR EXISTS (SELECT FROM app.image_evidence e JOIN app.image_attempt a USING(employee_id,attempt_id) WHERE a.employee_id=t.employee_id AND a.task_id=t.task_id))':''})
    AND NOT EXISTS(SELECT FROM app.memory_review WHERE payload IS NOT NULL)
    AND NOT EXISTS(SELECT FROM app.asset_check WHERE checked_at IS NULL AND frozen_at IS NULL)`)
  check(status==='t','核对数据库版本、绑定或在途业务，禁止带着未决任务切换')
}
type Entry = {bytes:number;sha:string}
function partPath(id:string,name:string) {
  check(name==='db'||volumes.some(v=>v===name),'未知恢复文件')
  return storage+'/'+id+'/'+(name==='db'?'pilot.dump':name+'.tar')
}
export function verifyPart(data:Buffer,entry:Entry) {
  check(data.length>0 && data.length===entry.bytes && digest(data)===entry.sha,'恢复文件摘要异常')
  return data
}
interface Bundle {
  id:string; created:string; expires:string; revision:string; platform:string; config:ReturnType<typeof config>
  tables:ReturnType<typeof fingerprint>; parts:Record<string,Entry>; images:Record<string,string>
}
export function readPart(bundle:Bundle,name:string) {
  const path=partPath(bundle.id,name)
  secure(path)
  return verifyPart(readFileSync(path),bundle.parts[name])
}
export function loadPoint(id:string) {
  check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),'恢复点格式错误')
  const file=storage+'/'+id+'/manifest.json'
  const receipt=receipts+'/'+id+'.sha256'
  for(const path of ['.local',storage,receipts,storage+'/'+id])secure(path,true)
  secure(file)
  secure(receipt)
  const raw=readFileSync(file)
  check(digest(raw)===readFileSync(receipt,'utf8').trim(),'备份清单异常')
  const bundle:Bundle=JSON.parse(raw.toString())
  check(bundle.id===id && Date.parse(bundle.expires)>Date.now(),'恢复点过期或编号不符')
  for(const part of ['db',...volumes])readPart(bundle,part)
  for(const name of secrets)check(/^[a-f0-9]{64}$/.test(bundle.config[name]??''),'配置版本缺失')
  if(bundle.tables.schema_migration.count>=13)for(const name of agentSecrets)
    check(/^[a-f0-9]{64}$/.test(bundle.config[name]??''),'管理凭据配置版本缺失')
  if(bundle.config['test-password']!==undefined)check(/^[a-f0-9]{64}$/.test(bundle.config['test-password']),'测试密码版本缺失')
  return bundle
}
function snapshot() {
  process.umask(0o077)
  secure('.local',true)
  for(const dir of [storage,receipts]){
    mkdirSync(dir,{mode:0o700,recursive:true})
    secure(dir,true)
  }
  const id=randomUUID()
  const cfg=config()
  const initial=docker(...live,'ps','--services','--status','running').split('\n').sort()
  check(initial.join()===['db',...services].sort().join(),'需要完整运行的本机试点')
  const images:Record<string,string>={}
  for(const service of initial){
    const container=docker(...live,'ps','-q',service)
    const [base,dir]=docker('inspect',container,'--format','{{.Image}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}').split('|')
    check(dir===process.cwd() && /^sha256:[a-f0-9]{64}$/.test(base),'容器来源不符')
    images[service]=base
  }
  // 重建镜像后旧容器仍能运行，但 Docker 可能已回收旧镜像标签。打包工具只需当前本机镜像内的 tar。
  const archiveTag=docker('inspect',docker(...live,'ps','-q','entry-a'),'--format','{{.Config.Image}}')
  check(/^dsh-enterprise-pilot-entry:[\w.-]+$/.test(archiveTag),'打包镜像来源不符')
  const archiveImage=docker('image','inspect',archiveTag,'--format','{{.Id}}')
  check(/^sha256:[a-f0-9]{64}$/.test(archiveImage),'打包镜像不可用')
  for(const volume of volumes) {
    const owner=(volume.startsWith('home')?'web-':'entry-')+volume.slice(-1)
    const mounts=JSON.parse(docker('inspect',docker(...live,'ps','-q',owner),'--format','{{json .Mounts}}'))
    const target=volume.startsWith('home')?'/home/node':volume.startsWith('ledger')?'/opt/image-ledger':'/opt/private-assets'
    check(mounts.some((m:{Name:string;Destination:string})=>m.Name===primary+'_'+volume&&m.Destination===target),'挂载不符')
  }
  idle(live)
  const start=Date.now()
  try {
    docker(...live,'stop',...services)
    check(docker(...live,'ps','--status','running','--services')==='db','未停写')
    idle(live)
    const created=new Date()
    const tables=fingerprint(live)
    const dir=storage+'/'+id
    mkdirSync(dir,{mode:0o700})
    const options={mode:0o600,flag:'wx',flush:true}
    const parts:Record<string,Entry>={}
    const add=(name:string,data:Buffer)=>{
      check(data.length>0,'快照为空')
      writeFileSync(partPath(id,name),data,options)
      parts[name]={bytes:data.length,sha:digest(data)}
    }
    add('db',execute('docker',[...live,'exec','-T','db','pg_dump','-U','postgres','-Fc','-d','pilot']))
    for(const name of volumes) {
      add(name,execute('docker',['run','--rm','--pull=never','--network','none','--read-only','--cap-drop=ALL',
        '--user','1000:1000','-v',primary+'_'+name+':/data:ro','--entrypoint','tar',archiveImage,'-cf','-','-C','/data','.']))
    }
    check(JSON.stringify(tables)===JSON.stringify(fingerprint(live)) && JSON.stringify(cfg)===JSON.stringify(config()),'备份期间数据变化')
    const bundle:Bundle={id,created:created.toISOString(),expires:new Date(+created+7*86400000).toISOString(),
      revision:execute('git',['rev-parse','HEAD']).toString().trim(),platform:process.arch,images,config:cfg,tables,parts}
    // 清单最后写入。备份只记录配置文件摘要，凭据留在受限配置目录。
    const manifest=JSON.stringify(bundle,null,2)+'\n'
    writeFileSync(dir+'/manifest.json',manifest,options)
    writeFileSync(receipts+'/'+id+'.sha256',digest(manifest)+'\n',options)
    loadPoint(id)
    console.log('恢复点',id,bundle.created,'到期',bundle.expires,'业务表',Object.keys(tables).length,'卷',volumes.length)
  } finally {
    // 只启动原有容器，避免因标签变化在备份期间隐式升级。
    docker(...live,'start','--wait','--wait-timeout','120',...services)
    console.log('原服务重新就绪，用时秒',Math.ceil((Date.now()-start)/1000))
  }
}
if(import.meta.main) {
  check(process.argv.length===3 && process.argv[2]==='--pause-and-backup','需显式指定 --pause-and-backup')
  snapshot()
}
