#!/bin/sh
# 新建隔离集群和合成清单，模型请求和只读工具调用全部通过本地模拟回执完成。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/connectors.XXXXXXXX")
network=
cluster=
cleanup() {
  if [ -n "$cluster" ]; then docker stop -t 3 "$cluster" >/dev/null || true; fi
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null || true; fi
  for file in db_admin db_app db_worker db_agent_admin memory_token manifest tokens; do
    if [ -f "$work/$file" ]; then unlink "$work/$file"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for file in db_admin db_app db_worker db_agent_admin memory_token; do
  node -p "require('node:crypto').randomBytes(32).toString('hex')" > "$work/$file"
done
cat > "$work/manifest" <<'JSON'
[{"id":"sales","label":"销售汇总","typeCode":10,"url":"https://metrics.example.com/today","timeoutMs":5000,"remoteTool":null,
"grants":[{"employeeId":"101","slotCode":10,"authVersion":1}],"columns":[{"field":"sales","label":"笔数"},{"field":"price","label":"合计元"},{"field":"present","label":"有数据"}]},
{"id":"history","label":"历史汇总","typeCode":10,"url":"https://metrics.example.com/history","timeoutMs":5000,"remoteTool":null,
"grants":[{"employeeId":"101","slotCode":10,"authVersion":1}],"columns":[{"field":"sales","label":"笔数"},{"field":"price","label":"合计元"},{"field":"present","label":"有数据"}]}]
JSON
hash=$(node -p "require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(process.argv[1])).digest('hex')" "$work/manifest")
printf '{"manifestHash":"%s","tokens":{"sales":"synthetic-token-only","history":"synthetic-token-history"}}\n' "$hash" > "$work/tokens"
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
  -c "ALTER DATABASE pilot SET pilot.connector_test='new-cluster'" \
  -c "SELECT app.agent_connector_save(gen_random_uuid(),1,'$hash',ARRAY['sales','history']) IS NOT NULL AS enabled"
docker run --rm --pull=never --read-only --cap-drop=ALL --network "$network" -e PILOT_SLOT=a \
  -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
  -v "$PWD/plugins/harness:/opt/pilot/plugins/harness:ro" -v "$PWD/tests/gateway:/opt/pilot/tests/gateway:ro" \
  -v "$work/memory_token:/run/secrets/memory_token:ro" -v "$work/db_app:/run/secrets/db_app:ro" \
  -v "$work/manifest:/run/secrets/agent_connectors:ro" -v "$work/tokens:/run/secrets/connector_tokens:ro" \
  "$image" node tests/gateway/connector-db.ts --isolated
