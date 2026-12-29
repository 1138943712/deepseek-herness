#!/bin/sh
# 独立内网、临时库和合成密钥。禁止复用试点库、员工凭据或服务商网络。
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .local
work=$(mktemp -d "$PWD/.local/test-work.XXXXXXXX")
project="pilot-test-work-$(node -p "require('node:crypto').randomBytes(10).toString('hex')")"
compose_test() { docker compose -p "$project" -f "$work/compose.yml" "$@"; }
cleanup() {
  if [ -f "$work/compose.yml" ]; then compose_test down --timeout 3 >/dev/null; fi
  for name in db_admin db_app db_worker memory_token compose.yml; do
    if [ -f "$work/$name" ]; then unlink "$work/$name"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for name in db_admin db_app db_worker memory_token; do
  node -p "require('node:crypto').randomBytes(32).toString('hex')" > "$work/$name"
done
pg=$(docker compose config --images db)
image=$(docker compose config --images entry-a | grep '^dsh-enterprise-pilot-entry:')
cat > "$work/compose.yml" <<YML
services:
  db:
    image: $pg
    pull_policy: never
    environment:
      POSTGRES_DB: pilot
      POSTGRES_PASSWORD_FILE: /run/secrets/db_admin
    tmpfs:
      - /var/lib/postgresql:rw,size=300m
    volumes:
      - "$work:/run/secrets:ro"
      - "$PWD/db:/opt/pilot/db:ro"
      - "$PWD/tests/database:/opt/pilot/tests/database:ro"
    healthcheck:
      test: ["CMD","pg_isready","-h","127.0.0.1","-U","postgres","-d","pilot"]
      interval: 1s
      timeout: 2s
      retries: 30
networks:
  default:
    internal: true
YML
compose_test up -d --wait --wait-timeout 40 db
node tests/database/work-upgrade.ts "$project" "$work/compose.yml"
docker run --rm --pull=never --read-only --cap-drop=ALL --network "${project}_default" \
  -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
  -v "$PWD/tests/database:/opt/pilot/tests/database:ro" -v "$work/db_app:/run/secrets/db_app:ro" \
  -v "$work/memory_token:/run/secrets/memory_token:ro" "$image" node tests/database/work-db.ts --isolated
