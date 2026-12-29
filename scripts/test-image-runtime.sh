#!/bin/sh
# 隔离的生图故障演练。临时数据库无外网，入口只挂合成配置和临时业务凭据。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/test-runtime.XXXXXXXX")
network=
cluster=
ledger=
cleanup() {
  if [ -n "$cluster" ]; then docker stop -t 3 "$cluster" >/dev/null || true; fi
  if [ -n "$ledger" ]; then docker volume rm "$ledger" >/dev/null || true; fi
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null || true; fi
  for file in db_admin db_app db_worker memory_token grsai; do
    if [ -f "$work/$file" ]; then unlink "$work/$file"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for file in db_admin db_app db_worker memory_token; do
  node -p "require('node:crypto').randomBytes(32).toString('hex')" > "$work/$file"
done
printf '%s\n' 'GRSAI_SUBMIT_ENABLED=false' 'GRSAI_MODEL=gpt-image-2.6' > "$work/grsai"
pg=$(docker compose config --images db)
image=$(docker compose config --images entry-a | grep '^dsh-enterprise-pilot-entry:')
network=$(docker network create --internal "pilot-$(basename "$work")")
ledger=$(docker volume create)
cluster=$(docker run --rm -d --network "$network" --network-alias db \
  --tmpfs /var/lib/postgresql:rw,size=300m -e POSTGRES_DB=pilot -e POSTGRES_PASSWORD_FILE=/run/secrets/db_admin \
  -v "$work:/run/secrets:ro" -v "$PWD/db:/opt/pilot/db:ro" "$pg")
for attempt in $(seq 1 30); do
  if docker exec "$cluster" pg_isready -h 127.0.0.1 -U postgres -d pilot >/dev/null; then break; fi
  sleep 1
done
docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot -f /opt/pilot/db/migrate.sql \
  -c "ALTER DATABASE pilot SET pilot.image_runtime_test='isolated'"
execute_tests() {
  suite=image-db.ts
  if [ "${1:-}" = "--agent-team" ] || [ "${1:-}" = "--agent-budget" ]; then suite=team-db.ts; fi
  if [ "${1:-}" = "--agent-six" ]; then suite=project-db.ts; fi
  if [ "${1:-}" = "--agent-control" ]; then suite=run-control-db.ts; fi
  if [ "${1:-}" = "--image-versions" ]; then suite=image-versions-db.ts; fi
  if [ "${1:-}" = "--image-agent" ]; then suite=image-agent-db.ts; fi
  if [ "${1:-}" = "--image-send" ]; then suite=image-send-db.ts; fi
  if [ "${1:-}" = "--agent-recovery" ]; then suite=agent-recovery-db.ts; fi
  if [ "${1:-}" = "--agent-phase3" ]; then suite=agent-phase3-db.ts; fi
  if [ "${1:-}" = "--image-local" ]; then suite=image-local-db.ts; fi
  if [ "${1:-}" = "--image-quality" ] || [ "${1:-}" = "--image-quality-timeout" ]; then suite=image-quality-db.ts; fi
  docker run --rm --read-only --cap-drop=ALL --network "$network" --tmpfs /tmp:rw,mode=1777,size=64m \
  -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
  -v "$PWD/plugins/harness:/opt/pilot/plugins/harness:ro" --tmpfs /run/memory:rw,mode=0700,uid=1000 --tmpfs /run/relay:rw,mode=0700,uid=1000 \
  -v "$work/memory_token:/run/secrets/memory_token:ro" \
  -v "$PWD/tests/gateway:/opt/pilot/tests/gateway:ro" -v "$work/db_app:/run/secrets/db_app:ro" \
  -v "$work/grsai:/run/secrets/grsai:ro" -v "$ledger:/opt/image-ledger" \
  "$image" node "tests/gateway/$suite" --isolated "$@"
}
if [ "${1:-}" = "--image-quality" ] || [ "${1:-}" = "--image-quality-timeout" ] || [ "${1:-}" = "--image-local" ]; then
  # 仅限本轮新建的无外网库。合成自助订单不经过生图服务商。
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
    -c 'UPDATE app.image_quota SET day_count=NULL,month_count=NULL,version_no=version_no+1 WHERE employee_id IN (101,102)'
  execute_tests "$1"
  exit 0
fi
if [ "${1:-}" = "--agent-budget" ]; then
  # 两个员工同一天各能预占一批。并发为一，第二个角色发送前须复核。
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
    -c "SET ROLE pilot_agent_admin; SELECT app.agent_budget_save(gen_random_uuid(),1,NULL,0.70,1)"
  execute_tests "$1"
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
    -c "SET ROLE pilot_agent_admin; SELECT app.agent_budget_save(gen_random_uuid(),2,0,NULL,1)"
  execute_tests "$1" --zero
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
    -c "SET ROLE pilot_agent_admin; SELECT app.agent_limits_save(gen_random_uuid(),3,3,6,12,7,32)"
  execute_tests "$1" --changed
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
    -c "SET ROLE pilot_agent_admin; SELECT app.agent_limits_save(gen_random_uuid(),4,3,6,12,20,32); SELECT app.agent_budget_save(gen_random_uuid(),5,NULL,3,1)"
  execute_tests "$1" --raised
  exit 0
fi
if [ "${1:-}" = "--agent-six" ] || [ "${1:-}" = "--agent-control" ]; then
  execute_tests "$1"
  exit 0
fi
if [ "${1:-}" = "--agent-team" ]; then
  execute_tests "$1"
  # 应用无步骤事件读取权限。仅由临时库所有者比对丢失回执与待核实事件的归属。
  docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot <<'SQL'
DO $$ BEGIN
  IF current_setting('pilot.image_runtime_test',true) IS DISTINCT FROM 'isolated' OR
    NOT EXISTS (SELECT FROM app.chat_usage u JOIN app.agent_step_event e USING(employee_id,event_key,step_no)
      WHERE u.template_version=23 AND u.step_no=3 AND u.status_code=30 AND e.kind_code=80)
    OR EXISTS (SELECT FROM app.chat_usage u JOIN app.agent_step_event e USING(employee_id,event_key,step_no)
      WHERE u.template_version BETWEEN 22 AND 24 AND u.status_code=20 AND e.kind_code IN (70,80,90))
  THEN RAISE EXCEPTION '并行角色异常与登记步骤不匹配'; END IF;
  IF NOT EXISTS (
    SELECT FROM app.agent_step_event e JOIN app.chat_usage u USING(employee_id,event_key,step_no)
      WHERE e.kind_code IN (50,80,180,190) AND u.status_code=30
      GROUP BY e.employee_id,e.event_key
      HAVING array_agg(e.kind_code ORDER BY e.step_no,e.kind_code)=ARRAY[50,80,190,50,80,180]::smallint[]
        AND min(e.step_no)=2 AND max(e.step_no)=3
  ) THEN RAISE EXCEPTION '同批两个异常未按原请求序号分别记录'; END IF;
  IF (SELECT count(*) FROM app.agent_step_event WHERE kind_code=250)<5 OR EXISTS (
    SELECT FROM app.agent_step_event e JOIN app.chat_usage u USING(employee_id,event_key)
      WHERE e.kind_code=250
  ) THEN RAISE EXCEPTION '本地核算事件缺失或产生了模型计量'; END IF;
  IF (SELECT count(DISTINCT kind_code) FROM app.agent_step_event WHERE kind_code IN (260,270,280,290))<>4
    OR EXISTS (SELECT FROM app.agent_step_event e
      LEFT JOIN app.chat_usage u USING(employee_id,event_key,step_no)
      WHERE (e.kind_code=260 AND (e.step_no<>1 OR u.template_version IS NULL OR u.template_version NOT IN (26,29,34)))
         OR (e.kind_code IN (270,280,290) AND (u.template_version IS DISTINCT FROM 30 OR u.status_code<>20)))
    OR EXISTS (SELECT FROM app.chat_usage u WHERE u.template_version=30 AND u.status_code=20 AND
      (SELECT count(*) FROM app.agent_step_event e WHERE e.employee_id=u.employee_id AND e.event_key=u.event_key
       AND e.kind_code IN (270,280,290))<>1)
  THEN RAISE EXCEPTION '校验审计与模型步骤不一致'; END IF;
END $$;
SQL
  exit 0
fi
if [ "${1:-}" = "--agent-phase3" ]; then
  execute_tests "$1"
  # 改变隔离库策略后重建进程，旧策略下未完成的任务不能继续外发。
  docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot <<'SQL'
DO $$ BEGIN
  IF current_setting('pilot.image_runtime_test',true) IS DISTINCT FROM 'isolated' OR
     EXISTS (SELECT 1 FROM app.image_task) OR
     NOT EXISTS (SELECT 1 FROM app.agent_step_event WHERE kind_code=10 AND tool_code=120) OR
     NOT EXISTS (SELECT 1 FROM app.agent_step_event WHERE kind_code=20) OR
     NOT EXISTS (SELECT 1 FROM app.agent_step_event WHERE kind_code=30)
  THEN RAISE EXCEPTION '未能验证隔离环境、表格、纠错、重新规划或零生图'; END IF;
END $$;
SET ROLE pilot_agent_admin;
SELECT app.agent_policy_save(gen_random_uuid(),24,1,5,60000,20000,2048,1,1,1,false,ARRAY[60]::smallint[]) IS NOT NULL AS tightened;
SQL
  execute_tests "$1" --policy-changed
  exit 0
fi
if [ "${1:-}" = "--agent-recovery" ]; then
  execute_tests "$1"
  # 应用角色只追加运行事件。临时库所有者核对四个专用取消用例，每步各有一条取消与模型事件。
  docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot <<'SQL'
DO $$ BEGIN
  IF (SELECT count(*) FROM (
      SELECT r.event_key FROM app.agent_run r JOIN app.agent_step_event e USING(employee_id,event_key)
      WHERE r.marker BETWEEN '00000000-0000-4000-af41-000000000001' AND '00000000-0000-4000-af41-000000000004'
      GROUP BY r.event_key HAVING array_agg(e.kind_code ORDER BY e.kind_code)=ARRAY[140,160]::smallint[]
    ) AS settled) <> 4 THEN RAISE EXCEPTION '取消、超时或模型事件计数不符'; END IF;
END $$;
SQL
  docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
    -c 'SET ROLE pilot_agent_admin; SELECT * FROM app.agent_setting_save(gen_random_uuid(),48,1)'
  execute_tests "$1" --policy-changed
  if docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot -f /opt/pilot/db/rollback-agent-recovery.sql >/dev/null 2>&1; then
    echo '已有断点被错误回退' >&2
    exit 1
  fi
  exit 0
fi
if [ "${1:-}" = "--image-versions" ] || [ "${1:-}" = "--image-agent" ] || [ "${1:-}" = "--image-send" ]; then
  execute_tests "$1"
  exit 0
fi
# 单独运行约五分钟，不改时钟、超时配置或登记时间。
if [ "${1:-}" = "--chat-deadlines" ]; then
  execute_tests --chat-deadlines
  exit 0
fi
# 专用集群中只有测试脚本持有运维权限。等最后一条合成消息的提交意图落库，模拟撤权先于发包。
docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot <<'SQL' &
DO $$ BEGIN
  FOR i IN 1..800 LOOP
    IF EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=101 AND stage_code=20
        AND event_key=encode(sha256('["chat","test-shutdown","cutoff"]'::bytea),'hex'))
    THEN RETURN; END IF;
    PERFORM pg_sleep(0.025);
  END LOOP;
  RAISE EXCEPTION '未检测到撤权测试任务';
END $$;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id IN (101,102);
SQL
watcher=$!
execute_tests
wait "$watcher"
docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=101 AND stage_code=50 AND result_code=20
      AND failure_code=40301 AND event_key=encode(sha256('["chat","test-shutdown","cutoff"]'::bytea),'hex'))
  THEN RAISE EXCEPTION '撤权前已登记但未发送的任务未关闭'; END IF;
END $$;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id IN (101,102);
SQL
execute_tests --reenabled
# J04 只在一次性集群中重放旧快照。保留更新的原库和独立计数卷，测试端始终无外网和真实密钥。
execute_tests --queue
docker exec "$cluster" pg_dump -U postgres -d pilot -Fc -f /tmp/before-attempts.dump
execute_tests --reserve
docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot \
  -c 'UPDATE app.image_quota SET day_count=NULL,month_count=NULL,version_no=version_no+1 WHERE employee_id IN (101,102)'
execute_tests --self
docker exec "$cluster" createdb -U postgres -T template0 pilot_restore
docker exec "$cluster" pg_restore -U postgres -d pilot_restore --single-transaction /tmp/before-attempts.dump
docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
ALTER DATABASE pilot RENAME TO pilot_newer;
ALTER DATABASE pilot_restore RENAME TO pilot;
ALTER DATABASE pilot SET pilot.image_runtime_test='isolated';
SQL
execute_tests --restored
