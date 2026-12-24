FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
WORKDIR /opt/pilot
COPY package.json package-lock.json ./

FROM base AS dependencies
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-fund --no-audit --fetch-retries=2 --fetch-retry-mintimeout=2000

FROM dependencies AS build
COPY tsconfig.json ./
COPY apps/ apps/
COPY plugins/ plugins/
COPY tests/mock-model/server.ts tests/mock-model/
RUN npm run build

FROM base AS entry
COPY --from=build /opt/pilot/dist/apps/pilot/bridge.js /opt/pilot/dist/apps/pilot/health.js ./
USER node
CMD ["node", "bridge.js"]

FROM dependencies AS workspace
COPY --from=build /opt/pilot/dist ./dist
COPY deploy/pilot/cordis.patch.yml ./deploy/pilot/
RUN mkdir -p /run/relay /home/node/workspace /home/node/.dsh && chown node:node /run/relay /home/node/workspace /home/node/.dsh
# 从只读镜像直接加载原生库，不在 noexec 的 /tmp 中复制和加载二进制文件。
ENV NARB_DISABLE_NATIVE_CACHE=1 HOME=/home/node DSH_HOME=/home/node/.dsh DSH_TELEMETRY_DISABLED=1 DSH_TELEMETRY_MODE=DISABLED PILOT_MOCK_PLACEHOLDER=offline-only
USER node
WORKDIR /home/node/workspace
CMD ["node", "/opt/pilot/dist/apps/pilot/workspace.js"]
