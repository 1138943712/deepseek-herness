#!/bin/sh
# 仅在专用临时数据库运行。测试镜像、源代码和 SQL 均使用当前仓库，密钥临时生成。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/test-image.XXXXXXXX")
cluster=
network=
cleanup() {
  if [ -n "$cluster" ]; then docker stop -t 3 "$cluster" >/dev/null || true; fi
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null || true; fi
  for name in db_admin db_app db_worker; do
    if [ -f "$work/$name" ]; then unlink "$work/$name"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for name in db_admin db_app db_worker; do
  node -p "require('node:crypto').randomBytes(32).toString('hex')" > "$work/$name"
done
pg=$(docker compose config --images db)
network=$(docker network create --internal "pilot-test-$(basename "$work")")
start_cluster() {
  cluster=$(docker run --pull=never -d --rm --network "$network" --network-alias db \
    --tmpfs /var/lib/postgresql:rw,size=300m -e POSTGRES_DB=pilot -e POSTGRES_PASSWORD_FILE=/run/secrets/db_admin \
    -v "$work:/run/secrets:ro" -v "$PWD/db:/opt/pilot/db:ro" \
    -v "$PWD/tests/database:/opt/pilot/tests/database:ro" "$pg")
  for attempt in $(seq 1 30); do
    if docker exec "$cluster" pg_isready -h 127.0.0.1 -U postgres -d pilot >/dev/null; then return 0; fi
    sleep 1
  done
  echo '临时数据库未就绪' >&2
  return 1
}
start_cluster
run_sql() {
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot -f "$1"
}
run_sql /opt/pilot/tests/database/reinstall.sql

# 在 v3 留有整理记录的基础上制造同名表冲突。安装事务必须完全回滚且原数据仍在。
query_db() {
  docker exec -i "$cluster" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d pilot
}
rollback_scope() {
  run_sql /opt/pilot/tests/database/rollback-seven.sql
  run_sql /opt/pilot/db/rollback-team-retry.sql
  run_sql /opt/pilot/db/rollback-work-records.sql
  run_sql /opt/pilot/db/rollback-send.sql
  run_sql /opt/pilot/db/rollback-agent-delivery.sql
  run_sql /opt/pilot/db/rollback-agent-cost.sql
  run_sql /opt/pilot/db/rollback-agent-quality.sql
  run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
  run_sql /opt/pilot/db/rollback-agent-team.sql
  run_sql /opt/pilot/db/rollback-agent-policy.sql
  run_sql /opt/pilot/db/rollback-agent-recovery.sql
  run_sql /opt/pilot/db/rollback-agent-settings.sql
  run_sql /opt/pilot/db/rollback-image-engine.sql
  run_sql /opt/pilot/db/rollback-image-studio.sql
  run_sql /opt/pilot/db/rollback-chat-steps.sql
  run_sql /opt/pilot/db/rollback-image-review.sql
  run_sql /opt/pilot/db/rollback-image-template.sql
  run_sql /opt/pilot/db/rollback-image-scope.sql
}
rollback_scope
run_sql /opt/pilot/db/rollback-chat-usage.sql
run_sql /opt/pilot/db/rollback-image-failure.sql
run_sql /opt/pilot/db/rollback-image.sql
query_db <<'SQL'
CREATE TABLE app.image_quota(dummy integer);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名对象未阻止升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>3 OR to_regclass('app.image_task') IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM app.memory_review WHERE employee_id=102 AND event_key=repeat('f',64))
    THEN RAISE EXCEPTION '迁移中断未完整回滚'; END IF;
END $$;
DROP TABLE app.image_quota;
SQL
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
BEGIN;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,
    model_id,execution_mode_code,input_type_code,request_text,stage_code)
SELECT employee_id,md5(seq::text)::uuid,auth_version,repeat('a',64),repeat(seq::text,64),repeat('f',64),
    'gpt-image-2.6',20,10,'合成指令',10 FROM app.employee_binding CROSS JOIN generate_series(1,2) seq
    WHERE employee_id=101;
UPDATE app.image_task SET execution_id=task_id,lease_until=clock_timestamp()+interval '30 seconds';
COMMIT;
SQL
# 两个后台领取不同任务，同时争夺同一员工最后一个名额。这里只测试 SQL，不调用服务商。
compete() {
  query_db <<SQL
BEGIN;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','${2:-101}',true);
DO \$\$ DECLARE
    id uuid:=md5('$1')::uuid;
    decision integer;
BEGIN
    decision:=app.reserve_image(id,id,gen_random_uuid(),'mock-a','test',repeat('a',64),'[]',${3:-1});
    IF decision=200 THEN
        PERFORM pg_sleep(0.3);
    ELSIF decision=42940 THEN
        UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=decision
            WHERE employee_id=app.employee_id() AND task_id=id AND stage_code=10 AND execution_id=id;
    ELSE RAISE EXCEPTION '预期外决策 %',decision; END IF;
END \$\$;
COMMIT;
SQL
}
compete 1 &
first=$!
compete 2 &
second=$!
wait "$first"
wait "$second"
run_sql /opt/pilot/db/migrate.sql
rollback_scope
run_sql /opt/pilot/db/rollback-chat-usage.sql
run_sql /opt/pilot/db/rollback-image-failure.sql
if run_sql /opt/pilot/db/rollback-image.sql >/dev/null 2>&1; then
  echo '已有尝试却未阻止降级' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_attempt WHERE employee_id=101 AND batch_id IS NOT NULL)<>1
       OR (SELECT count(*) FROM app.image_task WHERE employee_id=101 AND stage_code=20)<>1
       OR (SELECT count(*) FROM app.image_task WHERE employee_id=101 AND stage_code=50 AND result_code=20
           AND failure_code=42940)<>1
    THEN RAISE EXCEPTION '并发占用或重启后名额状态异常'; END IF;
END $$;
SELECT 'PASS PostgreSQL '||current_setting('server_version')||' 迁移中断回滚、双进程争用、重入和回退保护';
SQL

# 保留 v5 在途图片和旧事件，检验升级既不回填对话，也不能丢失已有调用。
rollback_scope
run_sql /opt/pilot/db/rollback-chat-usage.sql
query_db <<'SQL'
INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES (101,repeat('e',64),repeat('a',64));
CREATE TABLE app.chat_usage(dummy integer);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名对象未阻止 v6 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>5 OR
        (SELECT count(*) FROM app.image_attempt)<>1 THEN RAISE EXCEPTION 'v6 中断丢失原业务'; END IF;
END $$;
DROP TABLE app.chat_usage;
SQL
run_sql /opt/pilot/db/migrate.sql
test "$(echo 'SELECT count(*) FROM app.chat_usage' | query_db)" = 0
register_chat() {
  query_db <<'SQL'
BEGIN;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO $$ BEGIN
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('e',64),'deepseek-flash',1,10) ON CONFLICT DO NOTHING;
    IF FOUND THEN PERFORM pg_sleep(0.3); END IF;
END $$;
COMMIT;
SQL
}
register_chat &
first=$!
register_chat &
second=$!
wait "$first"
wait "$second"
if run_sql /opt/pilot/tests/database/rollback-seven.sql >/dev/null 2>&1; then
  echo '待核实登记未阻止 v25 回退' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.chat_usage WHERE employee_id=101 AND status_code=10)<>1 OR
       (SELECT count(*) FROM app.schema_migration)<>25 THEN RAISE EXCEPTION '在途回退改写了请求或版本'; END IF;
END $$;
UPDATE app.chat_usage SET status_code=20,input_tokens=55,output_tokens=3 WHERE status_code=10;
SQL
rollback_scope
if run_sql /opt/pilot/db/rollback-chat-usage.sql >/dev/null 2>&1; then
  echo '已有对话登记仍允许降级' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
rollback_scope
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>6 OR
       (SELECT count(*) FROM app.chat_usage WHERE employee_id=101 AND status_code=20 AND input_tokens=55 AND output_tokens=3)<>1 OR
       (SELECT count(*) FROM app.image_attempt)<>1 THEN RAISE EXCEPTION 'v6 重入或并发去重失败'; END IF;
END $$;
SELECT 'PASS 带 v5 数据升级冲突回滚、双进程普通对话去重、已有用量阻止降级';
SQL

# 在 v6 已有原验收单、聊天用量的库制造函数重名，核对整笔迁移回滚。
query_db <<'SQL'
CREATE FUNCTION app.check_self_image_quota() RETURNS integer LANGUAGE sql AS 'SELECT 0';
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名函数未阻止 v7 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>6 OR
       EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname='request_scope_code' AND NOT attisdropped)
    THEN RAISE EXCEPTION 'v7 中断未回滚'; END IF;
END $$;
DROP FUNCTION app.check_self_image_quota();
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
run_sql /opt/pilot/db/rollback-image-studio.sql
run_sql /opt/pilot/db/rollback-chat-steps.sql
run_sql /opt/pilot/db/rollback-image-review.sql
run_sql /opt/pilot/db/rollback-image-template.sql
query_db <<'SQL'
CREATE FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer) RETURNS integer LANGUAGE sql AS 'SELECT 0';
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名函数未阻止 v8 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>7 OR
       EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.image_attempt'::regclass
           AND conname='ck_image_attempt_template_version') OR
       (SELECT count(*) FROM app.image_attempt WHERE template_version=1)<>1
    THEN RAISE EXCEPTION 'v8 中断未回滚或原尝试已变更'; END IF;
END $$;
DROP FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer);
SQL
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task WHERE request_scope_code IS NOT NULL)
        OR EXISTS (SELECT 1 FROM app.image_quota WHERE version_no<>1)
    THEN RAISE EXCEPTION 'v7 改写旧任务或额度'; END IF;
END $$;
BEGIN;
UPDATE app.image_quota SET version_no=2,day_count=1,month_count=NULL WHERE employee_id=102;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='102';
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,
    model_id,execution_mode_code,input_type_code,request_text,stage_code,request_scope_code)
SELECT employee_id,md5(seq::text)::uuid,auth_version,repeat('d',64),repeat(seq::text,64),repeat('a',64),
    'gpt-image-2.6',20,10,'合成自助指令',10,20 FROM app.employee_binding CROSS JOIN generate_series(3,4) seq
    WHERE employee_id=102;
UPDATE app.image_task SET execution_id=task_id,lease_until=clock_timestamp()+interval '30 seconds'
    WHERE employee_id=102;
COMMIT;
SQL
compete 3 102 2 &
first=$!
compete 4 102 2 &
second=$!
wait "$first"
wait "$second"
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
run_sql /opt/pilot/db/rollback-image-studio.sql
run_sql /opt/pilot/db/rollback-chat-steps.sql
run_sql /opt/pilot/db/rollback-image-review.sql
if run_sql /opt/pilot/db/rollback-image-template.sql >/dev/null 2>&1; then
  echo '已有通用生图尝试仍允许降级' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>25 OR (SELECT count(*) FROM app.chat_usage)<>1 OR
       (SELECT count(*) FROM app.image_attempt WHERE employee_id=101 AND quota_version=1 AND template_version=1)<>1 OR
       (SELECT count(*) FROM app.image_attempt WHERE employee_id=102 AND quota_version=2 AND template_version=2)<>1 OR
       (SELECT count(*) FROM app.image_task WHERE employee_id=102 AND failure_code=42940)<>1
    THEN RAISE EXCEPTION 'v7 自助并发或重入后发现差异'; END IF;
END $$;
SELECT 'PASS v7、v8 中断回滚、双进程自助额度复核、模板版本、旧任务保留和降级保护';
SQL

# v9 的旧入口省略步骤，升级只增加默认值，保留旧恢复点中的每个业务字段。
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
run_sql /opt/pilot/db/rollback-image-studio.sql
run_sql /opt/pilot/db/rollback-chat-steps.sql
query_db <<'SQL'
CREATE TABLE public.chat_before AS SELECT to_jsonb(t) AS original FROM app.chat_usage t;
CREATE TABLE app.ux_chat_usage_pending(dummy integer);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名对象未阻止 v10 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>9 OR
       (SELECT to_jsonb(t) FROM app.chat_usage t) IS DISTINCT FROM (SELECT original FROM public.chat_before)
    THEN RAISE EXCEPTION 'v10 中断未完整回滚'; END IF;
END $$;
DROP TABLE app.ux_chat_usage_pending;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT to_jsonb(t)-'step_no'-ARRAY['cache_hit_tokens','cache_miss_tokens','price_version',
            'estimated_cost','provider_request_id','billing_request_id']::text[] FROM app.chat_usage t WHERE step_no=1)
        IS DISTINCT FROM (SELECT original FROM public.chat_before)
    THEN RAISE EXCEPTION 'v9 原用量在升级后发生变化'; END IF;
END $$;
BEGIN;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES (101,repeat('e',64),'deepseek-flash',1,10,2);
UPDATE app.chat_usage SET status_code=20,input_tokens=60,output_tokens=2
    WHERE employee_id=101 AND event_key=repeat('e',64) AND step_no=2 AND status_code=10;
COMMIT;
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
run_sql /opt/pilot/db/rollback-image-studio.sql
if run_sql /opt/pilot/db/rollback-chat-steps.sql >/dev/null 2>&1; then
  echo '已有多步用量仍允许降级' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.chat_usage)<>2 OR (SELECT sum(input_tokens) FROM app.chat_usage)<>115
    THEN RAISE EXCEPTION '拒绝降级后多步用量不完整'; END IF;
END $$;
COMMENT ON COLUMN app.chat_usage.step_no IS NULL;
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未查出对话步骤注释缺失' >&2
  exit 1
fi
echo 'PASS v9 用量升级、中断回滚、重入、多步用量降级保护及注释检查'

# v10→v11 冲突回滚后原单不变，新增附加记录只能来自同时登记的新任务。
query_db <<'SQL'
COMMENT ON COLUMN app.chat_usage.step_no IS '同一原消息内的模型请求序号，从 1 到 12。默认 1，不能为空。历史记录及单次优化使用第 1 步。';
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
run_sql /opt/pilot/db/rollback-image-studio.sql
query_db <<'SQL'
CREATE TABLE public.image_before AS SELECT to_jsonb(t) AS original FROM app.image_task t;
CREATE TABLE app.image_quality(dummy integer);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名对象未阻止 v11 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>10 OR to_regclass('app.image_reference') IS NOT NULL
       OR EXISTS (SELECT to_jsonb(t) FROM app.image_task t EXCEPT SELECT original FROM public.image_before)
    THEN RAISE EXCEPTION 'v11 迁移冲突未完整回滚'; END IF;
END $$;
DROP TABLE app.image_quality;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_task)<>(SELECT count(*) FROM public.image_before)
       OR EXISTS (SELECT 1 FROM app.image_task WHERE aspect_ratio_code<>10 OR archive_recovery_count<>0)
       OR EXISTS (SELECT to_jsonb(t)-'engine_code'-'aspect_ratio_code'-'archive_recovery_count' FROM app.image_task t
                  EXCEPT SELECT original FROM public.image_before)
       OR EXISTS (SELECT 1 FROM app.image_reference) OR EXISTS (SELECT 1 FROM app.image_quality)
    THEN RAISE EXCEPTION '升级改写了历史订单或自动补发了质检'; END IF;
END $$;
BEGIN;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
    execution_mode_code,input_type_code,request_text,stage_code)
SELECT employee_id,md5('old')::uuid,auth_version,repeat('a',64),repeat('b',64),repeat('c',64),
    'gpt-image-2.6',10,10,'合成原单',10 FROM app.employee_binding WHERE employee_id=101;
COMMIT;
BEGIN;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO $$ BEGIN
    BEGIN
        INSERT INTO app.image_quality(employee_id,task_id) VALUES (101,md5('old')::uuid);
        RAISE EXCEPTION '已提交的排队任务可追加质检';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
    execution_mode_code,input_type_code,request_text,stage_code)
SELECT employee_id,md5('new')::uuid,auth_version,repeat('b',64),repeat('c',64),repeat('a',64),
    'gpt-image-2.6',10,10,'合成新单',10 FROM app.employee_binding WHERE employee_id=101;
INSERT INTO app.image_quality(employee_id,task_id) VALUES (101,md5('new')::uuid);
COMMIT;
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
if run_sql /opt/pilot/db/rollback-image-studio.sql >/dev/null 2>&1; then
  echo '已有质检仍允许回退 v10' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_quality WHERE status_code=10)<>1
    THEN RAISE EXCEPTION '拒绝降级后质检记录丢失'; END IF;
END $$;
ALTER TABLE app.image_reference DISABLE ROW LEVEL SECURITY;
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未查出附加参考图 RLS 关闭' >&2
  exit 1
fi
echo 'PASS v10 订单升级、v11 中断回滚、重入、历史任务和降级保护、RLS 偏差识别'

# v11 带数据升级。中途冲突须完整恢复旧触发器，有本地任务时必须拒绝降级。
query_db <<'SQL'
ALTER TABLE app.image_reference ENABLE ROW LEVEL SECURITY;
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
run_sql /opt/pilot/db/rollback-image-engine.sql
query_db <<'SQL'
CREATE TABLE public.engine_before AS SELECT to_jsonb(t) AS original FROM app.image_task t;
CREATE FUNCTION app.finish_local_image() RETURNS integer LANGUAGE sql AS 'SELECT 0';
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名函数未阻止 v12 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>11 OR to_regprocedure('app.guard_image_engine()') IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app.image_task'::regclass
           AND tgname='image_task_guard' AND tgtype=23 AND tgenabled='O')
       OR EXISTS (SELECT to_jsonb(t) FROM app.image_task t EXCEPT SELECT original FROM public.engine_before)
    THEN RAISE EXCEPTION 'v12 冲突未完整回滚'; END IF;
END $$;
DROP FUNCTION app.finish_local_image();
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_task)<>(SELECT count(*) FROM public.engine_before)
       OR EXISTS (SELECT 1 FROM app.image_task WHERE engine_code<>10)
       OR EXISTS (SELECT to_jsonb(t)-'engine_code' FROM app.image_task t EXCEPT SELECT original FROM public.engine_before)
    THEN RAISE EXCEPTION 'v12 改变历史任务或执行方式'; END IF;
END $$;
SET ROLE pilot_app;
SET app.employee_id='101';
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
    SELECT 101,n,gen_random_uuid(),repeat(md5(n::text),2),20,4,4 FROM generate_series(96541,96542) n;
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
    execution_mode_code,request_scope_code,input_type_code,request_text,stage_code,reference_asset_id,reference_sha256,engine_code)
SELECT employee_id,md5('v12')::uuid,auth_version,repeat('f',64),repeat('c',64),repeat('a',64),
    'gpt-image-2.6',20,20,20,'合成本地任务',10,96541,repeat(md5('96541'),2),20
FROM app.employee_binding WHERE employee_id=101;
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
run_sql /opt/pilot/db/rollback-agent-policy.sql
run_sql /opt/pilot/db/rollback-agent-recovery.sql
run_sql /opt/pilot/db/rollback-agent-settings.sql
if run_sql /opt/pilot/db/rollback-image-engine.sql >/dev/null 2>&1; then
  echo '本地任务可降级为外发订单' >&2
  exit 1
fi
claim_local() {
  query_db <<'SQL'
BEGIN;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
WITH candidate AS (
    SELECT task_id,version_no FROM app.image_task WHERE employee_id=101 AND task_id=md5('v12')::uuid
      AND stage_code=10 AND lease_until IS NULL AND frozen_at IS NULL FOR UPDATE SKIP LOCKED)
UPDATE app.image_task t SET execution_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds'
FROM candidate c WHERE t.employee_id=101 AND t.task_id=c.task_id AND t.version_no=c.version_no;
COMMIT;
SQL
}
claim_local &
first=$!
claim_local &
second=$!
wait "$first"
wait "$second"
query_db <<'SQL'
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=101 AND task_id=md5('v12')::uuid
                   AND engine_code=20 AND execution_id IS NOT NULL AND version_no=2)
    THEN RAISE EXCEPTION '降级丢失本地任务或并发领取异常'; END IF;
    BEGIN
        UPDATE app.image_task SET engine_code=10 WHERE engine_code=20;
        RAISE EXCEPTION '可将本地处理切换成外发';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SET ROLE pilot_app;
SET app.employee_id='101';
DO $$ BEGIN
    BEGIN
        UPDATE app.image_task SET stage_code=50,result_code=10,output_asset_id=96542,progress=100
        WHERE employee_id=101 AND task_id=md5('v12')::uuid;
        RAISE EXCEPTION '可将旧素材伪装成本地成品';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;
ALTER TABLE app.image_attempt DISABLE TRIGGER image_attempt_engine_guard;
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未发现外发保护被关闭' >&2
  exit 1
fi
echo 'PASS v11 历史任务升级、v12 冲突回滚与重入、降级保护、并发领取、旧图拒绝和外发保护偏差识别'

# v15 到 v16。保留已有终态，分别检查在途、同名对象、跨连接混批、回退后再升级。
query_db <<'SQL'
ALTER TABLE app.image_attempt ENABLE TRIGGER image_attempt_engine_guard;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
query_db <<'SQL'
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT 101,repeat(c,64),repeat('0',64) FROM unnest(ARRAY['7','8','9']) c;
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
    VALUES (101,repeat('7',64),'deepseek-flash',20,10);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '待核实登记未阻止 v16 升级' >&2
  exit 1
fi
query_db <<'SQL'
UPDATE app.chat_usage SET status_code=20,input_tokens=4,output_tokens=0
    WHERE employee_id=101 AND event_key=repeat('7',64) AND status_code=10;
CREATE FUNCTION app.guard_chat_batch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名函数未阻止 v16 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>15 OR
       NOT EXISTS(SELECT FROM pg_index WHERE indexrelid='app.ux_chat_usage_pending'::regclass
          AND pg_get_expr(indpred,indrelid)='(status_code = 10)') OR
       EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass AND conname='ck_chat_usage_team_step')
    THEN RAISE EXCEPTION '中断未完整恢复 v15'; END IF;
END $$;
DROP FUNCTION app.guard_chat_batch();
SQL
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
ALTER TABLE app.chat_usage DISABLE TRIGGER chat_batch_guard;
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未发现 v16 混批保护被关闭' >&2
  exit 1
fi
query_db <<'SQL'
ALTER TABLE app.chat_usage ENABLE TRIGGER chat_batch_guard;
SQL
register_batch() {
  query_db <<SQL
BEGIN;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO \$\$ BEGIN
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        SELECT 101,repeat('8',64),'deepseek-flash',v,10,s FROM (VALUES $1) job(v,s) ON CONFLICT DO NOTHING;
    PERFORM pg_sleep(0.3);
EXCEPTION WHEN check_violation THEN NULL;
END \$\$;
COMMIT;
SQL
}
register_batch '(22,2),(24,3)' &
first=$!
register_batch '(25,4)' &
second=$!
wait "$first"
wait "$second"
query_db <<'SQL'
DO $$ DECLARE registered integer[]; BEGIN
    SELECT array_agg(template_version ORDER BY step_no) INTO registered FROM app.chat_usage
        WHERE employee_id=101 AND event_key=repeat('8',64) AND status_code=10;
    IF registered IS DISTINCT FROM ARRAY[22,24] AND registered IS DISTINCT FROM ARRAY[25]
    THEN RAISE EXCEPTION '并行清单与串行复核混登或部分提交'; END IF;
END $$;
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES (101,repeat('9',64),'deepseek-flash',26,10,1),(101,repeat('9',64),'deepseek-flash',27,10,2);
UPDATE app.chat_usage SET status_code=20,input_tokens=step_no,output_tokens=0
    WHERE employee_id=101 AND event_key IN (repeat('8',64),repeat('9',64)) AND status_code=10;
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
query_db <<'SQL'
CREATE TABLE public.team_before AS SELECT * FROM app.chat_usage;
SQL
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
run_sql /opt/pilot/db/rollback-agent-team.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>15 OR to_regprocedure('app.guard_chat_batch()') IS NOT NULL
       OR EXISTS(TABLE public.team_before EXCEPT TABLE app.chat_usage)
       OR EXISTS(TABLE app.chat_usage EXCEPT TABLE public.team_before)
    THEN RAISE EXCEPTION '退回 v15 时丢失历史用量或遗留触发器'; END IF;
END $$;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
query_db <<'SQL'
DO $$ BEGIN
    IF EXISTS(TABLE public.team_before EXCEPT TABLE app.chat_usage)
       OR EXISTS(TABLE app.chat_usage EXCEPT TABLE public.team_before)
    THEN RAISE EXCEPTION '重装 v16 时已结算用量变更'; END IF;
END $$;
SQL
echo 'PASS v16 在途拦截、冲突回滚、批次保护偏差、双连接混批拒绝与带终态账本回退重装'

# v17 升级和回退均核对在途请求。旧读端无法解释新事件，写入后不得回退。
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
query_db <<'SQL'
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES(101,repeat('7',64),1,160);
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('7',64),'deepseek-flash',20,10,2);
SQL
if run_sql /opt/pilot/db/rollback-agent-team.sql >/dev/null 2>&1; then
  echo '待核实登记未阻止 v16 回退' >&2
  exit 1
fi
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '待核实登记未阻止 v17 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>16 OR
       (SELECT count(*) FROM app.chat_usage WHERE employee_id=101 AND status_code=10)<>1
    THEN RAISE EXCEPTION '在途中断后版本或用量不符'; END IF;
END $$;
UPDATE app.chat_usage SET status_code=20,input_tokens=4,output_tokens=2
    WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=2;
CREATE TABLE public.events_before AS SELECT * FROM app.agent_step_event;
CREATE TABLE public.usage_before AS SELECT * FROM app.chat_usage;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
run_sql /opt/pilot/db/rollback-agent-diagnostics.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>16
       OR EXISTS(TABLE public.events_before EXCEPT TABLE app.agent_step_event)
       OR EXISTS(TABLE app.agent_step_event EXCEPT TABLE public.events_before)
       OR EXISTS(TABLE public.usage_before EXCEPT TABLE app.chat_usage)
       OR EXISTS(TABLE app.chat_usage EXCEPT TABLE public.usage_before)
    THEN RAISE EXCEPTION 'v17 升降级改写了原记录'; END IF;
    BEGIN
        INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES(101,repeat('7',64),2,250);
        RAISE EXCEPTION '回退后仍能写入新事件';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
query_db <<'SQL'
CREATE TABLE public.annotation AS SELECT col_description(attrelid,attnum) AS original
    FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass AND attname='kind_code';
COMMENT ON COLUMN app.agent_step_event.kind_code IS '170=错误的注释';
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未发现 v17 事件注释偏差' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    EXECUTE format('COMMENT ON COLUMN app.agent_step_event.kind_code IS %L',(SELECT original FROM public.annotation));
END $$;
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES(101,repeat('7',64),2,250);
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
if run_sql /opt/pilot/db/rollback-agent-diagnostics.sql >/dev/null 2>&1; then
  echo '已有新事件仍允许退回 v16' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>17 OR
       (SELECT count(*) FROM app.agent_step_event WHERE kind_code=250)<>1
    THEN RAISE EXCEPTION '回退失败后版本或新事件不符'; END IF;
END $$;
CREATE TABLE public.kind_check AS SELECT pg_get_constraintdef(oid) AS original
    FROM pg_constraint WHERE conrelid='app.agent_step_event'::regclass AND conname='ck_agent_step_kind';
ALTER TABLE app.agent_step_event DROP CONSTRAINT ck_agent_step_kind;
ALTER TABLE app.agent_step_event ADD CONSTRAINT ck_agent_step_kind CHECK(kind_code > 0);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未发现 v17 事件约束偏差' >&2
  exit 1
fi
echo 'PASS v17 带数据升级与回退、在途拦截、旧记录核对、新事件阻止降级及注释和约束偏差识别'

# v17 已有事件和账本，未交付的断点、待核实用量及迁移中断都不能造成部分升级。
query_db <<'SQL'
ALTER TABLE app.agent_step_event DROP CONSTRAINT ck_agent_step_kind;
DO $$ BEGIN
    EXECUTE 'ALTER TABLE app.agent_step_event ADD CONSTRAINT ck_agent_step_kind '||
        (SELECT original FROM public.kind_check);
END $$;
INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,stage_code,
        step_no,budget_ms,recover_until,config_version,checkpoint)
    SELECT employee_id,repeat('7',64),gen_random_uuid(),auth_version,repeat('1',64),repeat('8',64),
        30,2,50000,now()+interval '24 hours',1,'test' FROM app.employee_binding WHERE employee_id=101;
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '待交付断点未阻止 v18 升级' >&2
  exit 1
fi
query_db <<'SQL'
UPDATE app.agent_run SET stage_code=40,checkpoint=NULL WHERE employee_id=101 AND event_key=repeat('7',64) AND stage_code=30;
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('7',64),'deepseek-flash',29,10,3);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '待核实用量未阻止 v18 升级' >&2
  exit 1
fi
if run_sql /opt/pilot/db/rollback-agent-diagnostics.sql >/dev/null 2>&1; then
  echo '待核实用量未阻止 v17 回退' >&2
  exit 1
fi
query_db <<'SQL'
UPDATE app.chat_usage SET status_code=20,input_tokens=4,output_tokens=2
    WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=3 AND status_code=10;
CREATE TABLE public.quality_events_before AS TABLE app.agent_step_event;
CREATE TABLE public.quality_usage_before AS TABLE app.chat_usage;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step CHECK (step_no>0);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '同名约束未阻止 v18 升级' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>17 OR
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='app.agent_step_event'::regclass
        AND conname='ck_agent_step_kind') IS DISTINCT FROM (SELECT original FROM public.kind_check)
    THEN RAISE EXCEPTION 'v18 中断后未恢复原约束和版本'; END IF;
END $$;
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_quality_step;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
run_sql /opt/pilot/db/rollback-agent-quality.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>17
       OR EXISTS(TABLE public.quality_events_before EXCEPT TABLE app.agent_step_event)
       OR EXISTS(TABLE app.agent_step_event EXCEPT TABLE public.quality_events_before)
       OR EXISTS(TABLE public.quality_usage_before EXCEPT TABLE app.chat_usage)
       OR EXISTS(TABLE app.chat_usage EXCEPT TABLE public.quality_usage_before)
       OR EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass AND conname='ck_chat_usage_quality_step')
    THEN RAISE EXCEPTION 'v18 升降级改写了原记录或遗留新约束'; END IF;
    BEGIN
        INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES(101,repeat('7',64),4,260);
        RAISE EXCEPTION '退到 v17 仍能写入任务约束事件';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
query_db <<'SQL'
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES(101,repeat('7',64),4,260);
SQL
if run_sql /opt/pilot/db/rollback-agent-quality.sql >/dev/null 2>&1; then
  echo '已有新事件仍允许退回 v17' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>18 OR
       (SELECT count(*) FROM app.agent_step_event WHERE kind_code=260)<>1
    THEN RAISE EXCEPTION '拒绝回退后版本或任务约束事件不符'; END IF;
END $$;
-- 仅移除本临时库刚创建的合成事件，独立验证模板 30 的终态用量保护。
DELETE FROM app.agent_step_event WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=4 AND kind_code=260;
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('7',64),'deepseek-flash',30,10,4);
UPDATE app.chat_usage SET status_code=30 WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=4;
SQL
if run_sql /opt/pilot/db/rollback-agent-quality.sql >/dev/null 2>&1; then
  echo '已有校验用量仍允许退回 v17' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.chat_usage WHERE template_version=30 AND status_code=30)<>1
    THEN RAISE EXCEPTION '拒绝回退后校验记录不符'; END IF;
END $$;
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
query_db <<'SQL'
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_quality_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step CHECK (step_no>0);
SQL
if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
  echo '未发现 v18 校验步号约束偏差' >&2
  exit 1
fi
echo 'PASS v18 在途与断点拦截、中断恢复、带数据升降级、事件和终态用量分别阻止降级及步号约束偏差识别'

# v19 在 v18 已有账本上演练中断、无损回退、并发对账及新增明细保护。
reject_ledger_migration() {
  if run_sql /opt/pilot/db/migrate.sql >/dev/null 2>&1; then
    echo "$1" >&2
    exit 1
  fi
}
query_db <<'SQL'
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_quality_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step CHECK(template_version<>30 OR step_no IN (2,4));
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('7',64),'deepseek-flash',1,10,5);
SQL
reject_ledger_migration '待核实请求未阻止 v19 升级'
query_db <<'SQL'
UPDATE app.chat_usage SET status_code=30,input_tokens=7,output_tokens=1
    WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=5 AND status_code=10;
CREATE TABLE public.cost_before AS TABLE app.chat_usage;
CREATE TABLE app.idx_chat_usage_created(dummy integer);
SQL
reject_ledger_migration '同名对象未阻止 v19 升级'
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>18 OR to_regclass('app.idx_chat_usage_provider') IS NOT NULL
       OR EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass AND attname='price_version')
    THEN RAISE EXCEPTION 'v19 中断后未恢复原版本或账本'; END IF;
END $$;
DROP TABLE app.idx_chat_usage_created;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-cost.sql
query_db <<'SQL'
DO $$ BEGIN
    IF EXISTS(TABLE public.cost_before EXCEPT TABLE app.chat_usage)
       OR EXISTS(TABLE app.chat_usage EXCEPT TABLE public.cost_before)
       OR NOT has_table_privilege('pilot_app','app.chat_usage','SELECT')
       OR to_regprocedure('app.agent_cost_summary()') IS NOT NULL
       OR to_regprocedure('app.reconcile_chat_cost(text,integer,integer,numeric)') IS NOT NULL
    THEN RAISE EXCEPTION 'v19 升降级改动原账本、授权或遗留函数'; END IF;
END $$;
SQL
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('7',64),'deepseek-flash',1,10,6);
UPDATE app.chat_usage SET status_code=20,input_tokens=10,output_tokens=3,cache_hit_tokens=8,cache_miss_tokens=2,
    price_version=20,estimated_cost=0.00002832,provider_request_id='concurrent-a'
    WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=6 AND status_code=10;
ALTER TABLE app.audit_event ADD CONSTRAINT test_reject_cost CHECK(audit_action_code<>80) NOT VALID;
SQL
bill="SET ROLE pilot_owner; SELECT app.reconcile_chat_cost('concurrent-a',10,3,0.0001);"
if echo "$bill" | query_db >/dev/null 2>&1; then
  echo '审计失败时仍允许登记实付' >&2
  exit 1
fi
query_db <<'SQL'
ALTER TABLE app.audit_event DROP CONSTRAINT test_reject_cost;
DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM app.chat_usage WHERE provider_request_id='concurrent-a' AND cost IS NULL
        AND billing_request_id IS NULL AND estimated_cost=0.00002832)
    THEN RAISE EXCEPTION '对账审计中断改写了实付或估算'; END IF;
END $$;
SQL
echo "$bill" | query_db &
first_bill=$!
echo "$bill" | query_db &
second_bill=$!
wait "$first_bill"
wait "$second_bill"
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
if run_sql /opt/pilot/db/rollback-agent-cost.sql >/dev/null 2>&1; then
  echo '已有新版费用仍允许退回 v18' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>19 OR
       (SELECT count(*) FROM app.audit_event WHERE executor='pilot_owner' AND audit_action_code=80)<>1 OR
       NOT EXISTS(SELECT FROM app.chat_usage u JOIN app.audit_event a ON a.request_id=u.billing_request_id
           AND a.employee_id=u.employee_id WHERE u.provider_request_id='concurrent-a' AND u.cost=0.0001
           AND u.estimated_cost=0.00002832 AND a.audit_action_code=80 AND a.audit_outcome_code=10)
    THEN RAISE EXCEPTION '并发对账事件重复、费用丢失或版本改变'; END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.reconcile_chat_cost(text,integer,integer,numeric) TO pilot_agent_admin;
SQL
reject_ledger_migration '未发现管理角色误获对账写权限'
query_db <<'SQL'
REVOKE EXECUTE ON FUNCTION app.reconcile_chat_cost(text,integer,integer,numeric) FROM pilot_agent_admin;
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_price_version;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_price_version CHECK(price_version>0);
SQL
reject_ledger_migration '未发现 v19 计价版本约束偏差'
echo 'PASS v19 在途拦截、中断恢复、带数据升降级、对账审计中断和并发、降级保护、授权与价格版本偏差识别'

# v20 使用已对账的 v19 旧库。新增列、索引和管理函数要在同一事务中安装或撤回。
query_db <<'SQL'
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_price_version;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_price_version CHECK(price_version IN (10,20));
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('7',64),'deepseek-flash',1,10,7);
SQL
if run_sql /opt/pilot/db/rollback-agent-cost.sql >/dev/null 2>&1; then
  echo '待核实登记未阻止 v19 回退' >&2
  exit 1
fi
reject_ledger_migration '待核实请求未阻止 v20 升级'
query_db <<'SQL'
UPDATE app.chat_usage SET status_code=30 WHERE employee_id=101 AND event_key=repeat('7',64) AND step_no=7;
UPDATE app.agent_run SET stage_code=30,checkpoint='synthetic' WHERE employee_id=101 AND event_key=repeat('7',64) AND stage_code=40;
SQL
reject_ledger_migration '待交付断点未阻止 v20 升级'
query_db <<'SQL'
UPDATE app.agent_run SET stage_code=40,checkpoint=NULL WHERE employee_id=101 AND event_key=repeat('7',64) AND stage_code=30;
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES (101,repeat('7',64),4,290);
CREATE TABLE public.delivery_before AS TABLE app.agent_step_event;
CREATE TABLE public.bill_before AS TABLE app.chat_usage;
CREATE TABLE app.idx_agent_step_turn(dummy integer);
SQL
reject_ledger_migration '同名对象未阻止 v20 升级'
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>19 OR to_regprocedure('app.agent_delivery_summary()') IS NOT NULL
       OR EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass AND attname='delivery_reason_code')
    THEN RAISE EXCEPTION 'v20 中断后未恢复原版本或事件列'; END IF;
END $$;
DROP TABLE app.idx_agent_step_turn;
SQL
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/db/migrate.sql
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
run_sql /opt/pilot/db/rollback-agent-delivery.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>19 OR to_regprocedure('app.agent_delivery_summary()') IS NOT NULL
       OR to_regclass('app.idx_agent_step_turn') IS NOT NULL
       OR EXISTS(TABLE public.delivery_before EXCEPT TABLE app.agent_step_event)
       OR EXISTS(TABLE app.agent_step_event EXCEPT TABLE public.delivery_before)
       OR EXISTS(TABLE public.bill_before EXCEPT TABLE app.chat_usage)
       OR EXISTS(TABLE app.chat_usage EXCEPT TABLE public.bill_before)
    THEN RAISE EXCEPTION 'v20 升降级改写历史步骤、账本或残留管理对象'; END IF;
END $$;
SQL
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code,delivery_reason_code)
    VALUES(101,repeat('7',64),4,290,30);
SQL
run_sql /opt/pilot/tests/database/rollback-seven.sql
run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
run_sql /opt/pilot/db/rollback-send.sql
if run_sql /opt/pilot/db/rollback-agent-delivery.sql >/dev/null 2>&1; then
  echo '写入未交付原因后仍允许退回 v19' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>20
       OR (SELECT count(*) FROM app.agent_step_event WHERE delivery_reason_code=30)<>1
    THEN RAISE EXCEPTION '拒绝降级改写了原因或版本'; END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.agent_delivery_summary() TO pilot_worker;
SQL
reject_ledger_migration '未发现作业角色误获交付汇总权限'
query_db <<'SQL'
REVOKE EXECUTE ON FUNCTION app.agent_delivery_summary() FROM pilot_worker;
CREATE TABLE public.delivery_note AS SELECT col_description(attrelid,attnum) AS original
    FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass AND attname='delivery_reason_code';
COMMENT ON COLUMN app.agent_step_event.delivery_reason_code IS '10=错误的注释';
SQL
reject_ledger_migration '未发现交付原因注释偏差'
query_db <<'SQL'
DO $$ BEGIN
    EXECUTE format('COMMENT ON COLUMN app.agent_step_event.delivery_reason_code IS %L',(SELECT original FROM public.delivery_note));
END $$;
ALTER TABLE app.agent_step_event DROP CONSTRAINT ck_agent_delivery_reason;
ALTER TABLE app.agent_step_event ADD CONSTRAINT ck_agent_delivery_reason CHECK(delivery_reason_code>0);
SQL
reject_ledger_migration '未发现交付原因枚举偏差'
query_db <<'SQL'
ALTER TABLE app.agent_step_event DROP CONSTRAINT ck_agent_delivery_reason;
ALTER TABLE app.agent_step_event ADD CONSTRAINT ck_agent_delivery_reason CHECK(delivery_reason_code IN (10,20,30,40,50,60,70));
SQL
run_sql /opt/pilot/db/migrate.sql
echo 'PASS v20 在途与断点拦截、中断恢复、带旧事件与实付升降级、写入保护、授权及枚举注释与约束偏差识别'

run_sql /opt/pilot/tests/database/rollback-seven.sql

run_sql /opt/pilot/db/rollback-team-retry.sql
run_sql /opt/pilot/db/rollback-work-records.sql
# 有多图数据后不得收紧到单图，降级失败须保留原消息、出图序号和版本。
query_db <<'SQL'
SET app.employee_id='101';
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,output_no,
    fingerprint,model_id,execution_mode_code,input_type_code,request_text,stage_code)
SELECT employee_id,gen_random_uuid(),auth_version,repeat('e',64),repeat('9',64),n,
    repeat('d',64),'gpt-image-2.6',10,10,'合成图片',10
    FROM app.employee_binding CROSS JOIN generate_series(1,2) n WHERE employee_id=101;
SQL
if run_sql /opt/pilot/db/rollback-send.sql >/dev/null 2>&1; then
  echo '已有多图数据仍允许退回 v20' >&2
  exit 1
fi
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>21
       OR (SELECT count(*) FROM app.image_task WHERE employee_id=101
           AND session_key=repeat('e',64) AND event_key=repeat('9',64))<>2
    THEN RAISE EXCEPTION '拒绝降级改写了图片或版本'; END IF;
END $$;
SQL
echo 'PASS v21 已登记多图禁止降级和原单保全'
