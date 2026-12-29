#!/bin/sh
# 一次性 PostgreSQL，无外网。只挂载代码和随机测试令牌；不会连接现有工作区或加载服务商凭据。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/agent-seven.XXXXXXXX")
network=
cluster=
runner=
cleanup() {
  if [ -n "$runner" ]; then docker stop -t 3 "$runner" >/dev/null 2>&1 || true; fi
  if [ -n "$cluster" ]; then docker stop -t 3 "$cluster" >/dev/null || true; fi
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null || true; fi
  for file in db_admin db_app db_worker memory_token; do
    if [ -f "$work/$file" ]; then unlink "$work/$file"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for file in db_admin db_app db_worker memory_token; do
  node -p "require('node:crypto').randomBytes(32).toString('hex')" > "$work/$file"
done
pg=$(docker compose config --images db)
image=$(docker compose config --images entry-a | grep '^dsh-enterprise-pilot-entry:')
network=$(docker network create --internal "pilot-$(basename "$work")")
cluster=$(docker run --rm --pull=never -d --network "$network" --network-alias db \
  --tmpfs /var/lib/postgresql:rw,size=300m -e POSTGRES_DB=pilot -e POSTGRES_PASSWORD_FILE=/run/secrets/db_admin \
  -v "$work:/run/secrets:ro" -v "$PWD/db:/opt/pilot/db:ro" "$pg")
for attempt in $(seq 1 30); do
  if docker exec "$cluster" pg_isready -h 127.0.0.1 -U postgres -d pilot >/dev/null; then break; fi
  sleep 1
done
docker exec "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot -f /opt/pilot/db/migrate.sql \
  -c "ALTER DATABASE pilot SET pilot.agent_seven_test='new-cluster'"
runner="pilot-$(basename "$work")-runner"
docker run --rm --pull=never --name "$runner" --read-only --cap-drop=ALL --network "$network" \
  --tmpfs /run/memory:rw,mode=0700,uid=1000 --tmpfs /run/relay:rw,mode=0700,uid=1000 \
  -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
  -v "$PWD/plugins/harness:/opt/pilot/plugins/harness:ro" -v "$PWD/tests/gateway:/opt/pilot/tests/gateway:ro" \
  -v "$work/memory_token:/run/secrets/memory_token:ro" -v "$work/db_app:/run/secrets/db_app:ro" \
  "$image" node tests/gateway/agent-seven-db.ts --isolated
# 越过业务角色的行级过滤，从测试库所有者视角核查全库计量和在途状态。
docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot <<'SQL'
DO $$ BEGIN
  IF current_setting('pilot.agent_seven_test',true) IS DISTINCT FROM 'new-cluster'
    OR (SELECT count(*) FROM app.agent_run)<100 OR (SELECT count(DISTINCT employee_id) FROM app.agent_run)<>2
    OR EXISTS (SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    OR EXISTS (SELECT FROM app.chat_usage WHERE status_code=10)
    OR EXISTS (SELECT FROM app.image_task) THEN RAISE EXCEPTION '留出验收未完整结算或出现图片任务'; END IF;
END $$;
SELECT count(*) AS model_receipts,count(*) FILTER (WHERE status_code=20) AS accepted,
       count(*) FILTER (WHERE status_code=30) AS unconfirmed,
       (SELECT count(*) FROM app.agent_run) AS turns, (SELECT count(*) FROM app.image_task) AS images
  FROM app.chat_usage;
SQL
