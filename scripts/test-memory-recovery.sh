#!/bin/sh
# 仅使用两个临时内部网络、临时 PostgreSQL 18 集群和合成样本。无需任何模型配置。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/test-memory-recovery.XXXXXXXX")
source_db=
target_db=
source_net=
target_net=
cleanup() {
  for container in "$source_db" "$target_db"; do
    if [ -n "$container" ]; then docker stop -t 3 "$container" >/dev/null || true; fi
  done
  for net in "$source_net" "$target_net"; do
    if [ -n "$net" ]; then docker network rm "$net" >/dev/null || true; fi
  done
  # 仅释放 mktemp 刚创建的演练目录。临时文件不保留到下一轮。
  case "$work" in "$PWD"/.local/test-memory-recovery.????????) find "$work" -depth -delete ;; esac
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mkdir "$work/keys" "$work/assets"
for file in db_admin db_app db_worker; do
  node -p "require('node:crypto').randomBytes(32).toString('hex')" > "$work/keys/$file"
done
printf '%s\n' 'GRSAI_SUBMIT_ENABLED=false' 'GRSAI_MODEL=gpt-image-2.6' > "$work/keys/grsai"
pg=$(docker compose config --images db)
image=$(docker compose config --images entry-a | grep '^dsh-enterprise-pilot-entry:')
source_net=$(docker network create --internal "$(basename "$work")-source")
target_net=$(docker network create --internal "$(basename "$work")-target")
start_db() {
  docker run --pull=never --rm -d --network "$1" --network-alias db \
    --tmpfs /var/lib/postgresql:rw,size=300m -e POSTGRES_DB=pilot -e POSTGRES_PASSWORD_FILE=/run/secrets/db_admin \
    -v "$work/keys:/run/secrets:ro" -v "$PWD/db:/opt/pilot/db:ro" "$pg"
}
source_db=$(start_db "$source_net")
target_db=$(start_db "$target_net")
for db in "$source_db" "$target_db"; do
  for attempt in $(seq 1 30); do
    if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d pilot >/dev/null; then break; fi
    sleep 1
  done
  docker exec "$db" psql -X -q -U postgres -v ON_ERROR_STOP=1 -d pilot -f /opt/pilot/db/migrate.sql \
    -c "ALTER DATABASE pilot SET pilot.memory_drill='isolated'"
done
run_fixture() {
  docker run --pull=never --rm --network "$1" --read-only --cap-drop=ALL \
    -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
    -v "$PWD/tests/gateway:/opt/pilot/tests/gateway:ro" -v "$work/keys/db_app:/run/secrets/db_app:ro" \
    -v "$work/keys/grsai:/run/secrets/grsai:ro" -v "$work/$2:/opt/private-assets" \
    "$image" node "tests/gateway/$3.ts" --isolated "$4"
}
# 既有的故障、迟到回执测试只写入新集群的初始试验库，真正恢复到另一空库。
run_fixture "$source_net" assets memory-db regression
run_fixture "$target_net" assets review-db regression
run_fixture "$source_net" assets memory-recovery seed
docker exec "$source_db" pg_dump -Fc -U postgres -d pilot > "$work/snapshot.dump"
cp -Rp "$work/assets" "$work/restored"
run_fixture "$source_net" assets memory-recovery withdraw
docker exec "$source_db" psql -X -qAt -U postgres -d pilot \
  -f /opt/pilot/db/memory-recovery-export.sql > "$work/latest.json"
if grep -Eq '背景|清单|rule_text|excerpt|payload' "$work/latest.json"; then exit 1; fi
digest_file() {
  node -p "require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(process.argv[1])).digest('hex')" "$1"
}
sha=$(digest_file "$work/latest.json")
docker exec "$target_db" createdb -U postgres pilot_recovery
docker exec -i "$target_db" pg_restore -U postgres --single-transaction --exit-on-error -d pilot_recovery < "$work/snapshot.dump"
apply_checkpoint() {
  docker exec -i "$target_db" psql -X -q -U postgres -d pilot_recovery -v expected_sha256="$1" \
    -f /opt/pilot/db/memory-recovery-apply.sql
}
# 缺清单、错摘要、遗漏撤回或员工绑定不符均需回滚。错误文案必须对应预期，不能误判其他故障。
if apply_checkpoint "$sha" </dev/null 2>"$work/empty.log"; then exit 1; fi
if apply_checkpoint invalid < "$work/latest.json" 2>"$work/mismatch.log"; then exit 1; fi
grep -q '记忆清单摘要不一致' "$work/mismatch.log"
node - "$work" <<'NODE'
const fs = require('node:fs')
const root = process.argv[2]
const valid = JSON.parse(fs.readFileSync(root+'/latest.json','utf8'))
fs.writeFileSync(root+'/incomplete.json', JSON.stringify({...valid, withdrawals:[]})+'\n')
valid.bindings[0].auth_version++
fs.writeFileSync(root+'/wrong-binding.json', JSON.stringify(valid)+'\n')
NODE
for fixture in incomplete wrong-binding; do
  file="$work/$fixture.json"
  if apply_checkpoint "$(digest_file "$file")" < "$file" 2>"$work/$fixture.log"; then exit 1; fi
done
grep -q '版本与撤回证据冲突' "$work/incomplete.log"
grep -q '员工绑定不一致' "$work/wrong-binding.log"
test "$(docker exec "$target_db" psql -X -qAt -U postgres -d pilot_recovery \
  -c 'SELECT (SELECT count(*) FROM app.memory_version WHERE employee_id=101 AND topic_code=110)=2
      AND NOT EXISTS (SELECT FROM app.memory_withdrawal)
      AND (SELECT count(*) FROM app.memory_review WHERE payload IS NOT NULL)=1')" = t
apply_checkpoint "$sha" < "$work/latest.json"
apply_checkpoint "$sha" < "$work/latest.json"
docker exec "$target_db" psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE pilot RENAME TO pilot_regression" \
  -c "ALTER DATABASE pilot_recovery RENAME TO pilot" \
  -c "REVOKE TEMPORARY ON DATABASE pilot FROM PUBLIC" \
  -c "ALTER DATABASE pilot SET pilot.memory_drill='isolated'"
run_fixture "$target_net" restored memory-recovery verify
echo 'PASS M04/M04a 旧库还原，缺清单、错摘要、缺撤回和错绑定阻断。单项撤回、停用、在途任务取消、重放去重、本人重设及原图下载通过。'
