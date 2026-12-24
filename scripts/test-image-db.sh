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
  cluster=$(docker run -d --rm --network "$network" --network-alias db \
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
SELECT set_config('app.employee_id','101',true);
DO \$\$ DECLARE
    id uuid:=md5('$1')::uuid;
    decision integer;
BEGIN
    decision:=app.reserve_image(id,id,gen_random_uuid(),'mock-a','test',repeat('a',64),'[]');
    IF decision=200 THEN
        PERFORM pg_sleep(0.3);
    ELSIF decision=42940 THEN
        UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=decision
            WHERE employee_id=101 AND task_id=id AND stage_code=10 AND execution_id=id;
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
if run_sql /opt/pilot/db/rollback-chat-usage.sql >/dev/null 2>&1; then
  echo '已有对话登记仍允许降级' >&2
  exit 1
fi
run_sql /opt/pilot/db/migrate.sql
query_db <<'SQL'
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>6 OR
       (SELECT count(*) FROM app.chat_usage WHERE employee_id=101 AND status_code=10)<>1 OR
       (SELECT count(*) FROM app.image_attempt)<>1 THEN RAISE EXCEPTION 'v6 重入或并发去重失败'; END IF;
END $$;
SELECT 'PASS 带 v5 数据升级冲突回滚、双进程普通对话去重、已有用量阻止降级';
SQL
