FROM node:24.22.3-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623 AS harness-source
WORKDIR /opt/dsh
RUN --mount=type=cache,target=/root/.npm npm install --global --ignore-scripts --no-fund --no-audit pnpm@11.28.5
ENV CI=true DSH_CLIENT_COMMIT_HASH=22a53e17f6b4c38096bfa655da76c46f2f9887b3 DSH_TYPESCRIPT_COMPILER=tsrs
COPY upstream/deepseek-harness/ ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
RUN --network=none pnpm run build:artifacts --serial
RUN test -f apps/cli/lib/bin.js && test -f apps/web/dist/index.html && test -f .dsh-build/client-build-environment.json

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
WORKDIR /opt/pilot

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-fund --no-audit --fetch-retries=2 --fetch-retry-mintimeout=2000

FROM dependencies AS build
COPY tsconfig.json ./
COPY apps/ apps/
COPY packages/contracts/ packages/contracts/
COPY plugins/ plugins/
COPY tests/mock-model/server.ts tests/mock-model/
RUN npm run build

FROM base AS entry
RUN install -d -m 0700 -o node -g node /run/memory /opt/image-ledger
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-fund --no-audit && install -d -m 0700 -o node -g node /opt/private-assets
COPY --from=build /opt/pilot/dist ./dist
USER node
CMD ["node", "dist/apps/gateway/main.js"]

FROM base AS workspace
COPY --from=harness-source /opt/dsh /opt/dsh
COPY package.json ./
COPY --from=build /opt/pilot/dist/apps/pilot ./dist/apps/pilot
COPY --from=build /opt/pilot/dist/tests/mock-model ./dist/tests/mock-model
COPY --from=build /opt/pilot/dist/plugins ./dist/plugins
COPY --from=build /opt/pilot/dist/packages/contracts ./dist/packages/contracts
COPY deploy/pilot/cordis.patch.yml ./deploy/pilot/
RUN install -d -m 0700 -o node -g node /run/memory /run/relay /home/node/workspace /home/node/.dsh
# 从只读镜像直接加载原生库，不在 noexec 的 /tmp 中复制和加载二进制文件。
ENV NARB_DISABLE_NATIVE_CACHE=1 HOME=/home/node DSH_HOME=/home/node/.dsh DSH_TELEMETRY_DISABLED=1 DSH_TELEMETRY_MODE=DISABLED PILOT_MOCK_PLACEHOLDER=offline-only
USER node
WORKDIR /home/node/workspace
CMD ["node", "/opt/pilot/dist/apps/pilot/workspace.js"]
