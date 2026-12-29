#!/bin/sh
# 离线评测使用本机预构建入口镜像，只读挂载本次源码和测试，不挂载数据库、模型密钥、工作区或历史结果。
set -eu
cd "$(dirname "$0")/.."
image=$(docker compose config --images entry-a | grep '^dsh-enterprise-pilot-entry:')
docker run --rm --pull=never --network none --read-only --cap-drop ALL --security-opt=no-new-privileges \
  --tmpfs /tmp:rw,mode=1777,size=32m \
  -v "$PWD/apps:/opt/pilot/apps:ro" -v "$PWD/packages/contracts:/opt/pilot/packages/contracts:ro" \
  -v "$PWD/plugins/harness:/opt/pilot/plugins/harness:ro" -v "$PWD/tests/gateway:/opt/pilot/tests/gateway:ro" \
  "$image" node tests/gateway/agent-eight-report.ts
