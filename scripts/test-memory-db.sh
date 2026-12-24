#!/bin/sh
# 仅在专用临时数据库运行。测试镜像、源代码和 SQL 均使用当前仓库，密钥临时生成。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/test-memory.XXXXXXXX")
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
image=$(docker compose config --images entry-a | grep '^dsh-enterprise-pilot-entry:')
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
# 重装演练会在库内保留升级样例。服务层另建空库，避免混用证据。
docker stop -t 3 "$cluster" >/dev/null
cluster=
start_cluster
run_sql /opt/pilot/db/migrate.sql
for suite in memory-db review-db; do
  docker run --rm --read-only --cap-drop=ALL --network "$network" \
    -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
    -v "$PWD/tests/gateway:/opt/pilot/tests/gateway:ro" -v "$work/db_app:/run/secrets/db_app:ro" \
    "$image" node "tests/gateway/$suite.ts" --isolated
done
