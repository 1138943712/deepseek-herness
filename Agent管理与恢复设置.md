# Agent 管理与恢复设置

## 登录和权限

在部署机器上打开[本机入口](http://127.0.0.1:18681/portal)，使用独立账号 `admin` 登录。已登录员工账号时先退出。管理员页面只显示恢复设置和退出操作，无法进入员工工作区、查询记忆、文件、聊天或任务，也不能调用模型。员工 A、B 均无管理权限。局域网入口只接受原有员工账号，和回环入口分别校验来源和会话。

管理会话空闲 30 分钟或登录满 8 小时后失效。读取或保存配置会更新活动时间，后台检查登录状态不会续期。每分钟最多允许 6 次管理员密码校验，同时只执行一次。浏览器切换账号、退出或会话到期后需重新登录。

## 修改恢复时间

在“恢复有效期”输入 1 至 168 的整小时数，默认 24 小时。保存成功后两个工作区共用该设置。已中断任务保留原有截止时间。延长时限不会重新激活超时、撤权或结果无法确认的任务。

- 发生版本冲突时，页面重新读取生效值并保留输入。先核对其他会话的修改，再决定是否保存。
- 保存时连接中断或结果不明，页面会暂停编辑。点击“重新读取”核对生效值，页面不会自动重发修改。
- 所有授权仅涉及恢复策略。修改时长不会触发生成图片或重新提交模型请求。

## 启用、轮换和停用

先按[部署与运维规范](./部署与运维规范.md)备份并核对版本。在项目根目录运行 `node scripts/enterprise.ts prepare`，缺少配置时会创建独立的数据库凭据 `db_agent_admin` 和默认停用的登录记录 `login_admin`。已有凭据保持不变。首次升级需通过项目的 `migrate` 服务应用[数据库迁移](./db/migrate.sql)并部署匹配的镜像。管理权限从 v13 引入，任务断点从 v14 引入。无管理数据库凭据的隔离测试库会禁用该数据库角色登录。

下列操作用于已完成升级的本机试点。若同时启用了局域网入口，重建命令请沿用原有的 `docker compose -f compose.yaml -f compose.lan.yaml` 前缀，以保留员工访问。使用受信终端执行，在操作前安排好维护时间。重建 `portal` 会清空入口会话，两个员工也需要重新登录。重建不会删除数据卷。

首次启用或轮换密码时，在本机交互式 zsh 终端关闭命令跟踪，通过无回显输入设置独立强密码。脚本只通过标准输入接收密码，保存加盐的 scrypt 哈希。不要把密码作为命令参数，不要复用员工密码。

```zsh
set +x
read -rs 'admin_password?管理员新密码：' &&
  printf '%s' "$admin_password" | node scripts/enterprise.ts set-admin-password &&
  docker compose up -d --no-deps --force-recreate --wait portal
unset admin_password
```

停用管理员时执行以下命令。只有重建成功后新配置才会生效，需再检查管理员无法登录、旧会话已失效和员工仍可以登录。

```sh
node scripts/enterprise.ts disable-admin &&
  docker compose up -d --no-deps --force-recreate --wait portal
```

## 接口和审计

管理员使用现有登录流程。登录成功后 `GET /api/v1/session` 返回的数据包含 `username` 为 `admin`、`canManageAgent` 为 `true` 和当前 `csrf`。读取和修改配置均需携带该会话的 `X-CSRF-Token`，写入请求还须来自同一来源。会话标识、令牌和密码不得放进 URL 或日志。

- `GET /api/v1/agent-settings` 读取当前整小时数和版本。
- `PATCH /api/v1/agent-settings` 使用 `application/json`，只接受 `recoveryHours` 和当前 `configVersion`。例如提交 `{"recoveryHours":48,"configVersion":1}`。
- 成功响应示例为 `{"code":200,"data":{"recoveryHours":48,"configVersion":2},"message":"设置已保存"}`。冲突返回 HTTP 409 和业务码 `40902`。员工请求返回 `40301`，未登录或登录过期返回 `40101`。失败时 `data` 为 `null`。

[管理数据库角色](./db/migrations/013-agent-settings.sql)只能通过限定的函数读取策略、保存配置和追加审计，无法直接读写业务表。配置变更和成功审计在同一事务提交，任一步失败即回滚。审计保留请求标识、管理身份、动作、结果、原因、发生时间和变更前后的时长及新版本。经授权的运维人员可按响应头 `X-Request-Id` 核对，不记录员工内容和凭据。

## 验证与回退

- `node --test tests/gateway/agent-settings.test.ts tests/gateway/auth.test.ts` 使用合成账号和临时端口验证回环权限、校验、会话、限流和版本冲突。
- `node tests/web/agent-settings.ts` 使用独立无头 Chrome 和模拟回执验证登录、保存、冲突、失联核对及退出。
- `sh scripts/test-image-db.sh` 用隔离的 PostgreSQL 18 验证数据库迁移、权限、审计失败回滚和逐版回退。

只需关闭入口时，停用管理员即可保留配置和审计。数据库回退前停止写入，验证备份并按版本逆序处理。仅当当前数据库为 v13、仍是初始配置且没有管理审计时，才可使用[回退脚本](./db/rollback-agent-settings.sql)回到 v12。已有审计或配置变更时脚本会拒绝执行，保留记录并向前修复。
