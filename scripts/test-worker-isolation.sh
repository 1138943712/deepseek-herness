#!/bin/sh
# S03a 使用独立内网、临时凭据和内存盘。受限进程不能访问管理员连接或真实素材。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/test-worker.XXXXXXXX")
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
network=$(docker network create --internal "pilot-$(basename "$work")")
cluster=$(docker run --rm -d --network "$network" --network-alias db \
  --tmpfs /var/lib/postgresql:rw,size=300m -e POSTGRES_DB=pilot -e POSTGRES_PASSWORD_FILE=/run/secrets/db_admin \
  -v "$work:/run/secrets:ro" -v "$PWD/db:/opt/pilot/db:ro" "$pg")
for attempt in $(seq 1 30); do
  if docker exec "$cluster" pg_isready -h 127.0.0.1 -U postgres -d pilot >/dev/null; then break; fi
  sleep 1
done
sql() {
  docker exec -i "$cluster" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d pilot "$@"
}
workers() {
  docker run --rm --read-only --cap-drop=ALL --network "$network" \
    -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
    -v "$PWD/tests/database:/opt/pilot/tests/database:ro" -v "$work/db_worker:/run/secrets/db_worker:ro" \
    "$image" node tests/database/worker-isolation.ts --isolated "$1"
}
sql -f /opt/pilot/db/migrate.sql -c "ALTER DATABASE pilot SET pilot.worker_isolation='disposable'"
sql <<'SQL'
SET ROLE pilot_app;
BEGIN;
SET LOCAL app.employee_id='101';
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
  SELECT 101,n,gen_random_uuid(),repeat('a',64),100,10,10 FROM unnest(ARRAY[812,813]) n;
DO $$ BEGIN
  BEGIN
    INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
      VALUES(102,999,gen_random_uuid(),repeat('f',64),100,10,10);
    RAISE EXCEPTION '跨员工伪造任务成功';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE app.asset_check SET employee_id=102 WHERE employee_id=101;
    RAISE EXCEPTION '入口角色改写了受限队列';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
COMMIT;
BEGIN;
SET LOCAL app.employee_id='102';
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
  SELECT 102,n,gen_random_uuid(),repeat('b',64),100,10,10 FROM unnest(ARRAY[812,814]) n;
COMMIT;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM app.asset) THEN RAISE EXCEPTION '未设置身份时泄露素材'; END IF;
END $$;
SQL
workers race
sql <<'SQL'
DO $$ BEGIN
  IF (SELECT count(DISTINCT execution_id) FROM app.asset_check)<>4
    OR (SELECT count(*) FROM app.asset_check)<>4
    OR EXISTS (SELECT 1 FROM app.asset_check GROUP BY employee_id HAVING count(checked_at)<>2)
  THEN RAISE EXCEPTION '两名员工的并发核验数量不符'; END IF;
END $$;
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
  SELECT n,815,gen_random_uuid(),repeat('c',64),100,10,10 FROM unnest(ARRAY[101,102]) n;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
SQL
workers revoked
sql <<'SQL'
UPDATE app.employee_binding SET status_code=10 WHERE employee_id=101;
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
  VALUES (101,816,gen_random_uuid(),repeat('d',64),100,10,10);
SQL
workers restored
sql <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.asset_check WHERE employee_id=101 AND asset_id=815
    AND frozen_at IS NOT NULL AND execution_id IS NULL AND auth_version=1)
    OR NOT EXISTS (SELECT 1 FROM app.asset_check WHERE employee_id=102 AND asset_id=815 AND checked_at IS NOT NULL)
    OR NOT EXISTS (SELECT 1 FROM app.asset_check WHERE employee_id=101 AND asset_id=816
      AND auth_version=3 AND checked_at IS NOT NULL)
    OR (SELECT count(*) FROM app.audit_event WHERE audit_action_code=50)<>6
    OR (SELECT count(DISTINCT j.execution_id) FROM app.asset_check j JOIN app.audit_event a
      ON a.employee_id=j.employee_id AND a.request_id=j.execution_id AND a.object_id=j.asset_id::text
      AND a.auth_version=j.auth_version AND a.executor='pilot_worker'
      AND a.audit_action_code=50 AND a.audit_outcome_code=10)<>6
    OR EXISTS (SELECT 1 FROM app.image_attempt)
  THEN RAISE EXCEPTION '冻结、重新授权、执行审计或零外发检查失败'; END IF;
END $$;
SQL
echo 'PASS S03a 双进程并发核验 A/B 各两条，拒绝伪造，停用冻结一条，恢复后仅核验新任务，六条执行审计唯一匹配。'
