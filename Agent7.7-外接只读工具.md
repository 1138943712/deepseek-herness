# 外接只读工具与 CSV 核对

## 员工如何使用

新部署的外部工具默认全部关闭。管理员在 **Agent 管理 → 外接工具 → 发现工具** 中查看运维已部署的工具，并向员工提供名称。发现操作只读本机清单。员工在本人工作区的独立文字消息中使用工具，每次只查一个指标组。

```text
查询外部指标：销售汇总
```

也可直接粘贴带表头的 CSV。表格最多 2,000 个字符，至少两列、一个非空数据行，表头非空且不重复。纯空白行忽略，短行缺少的单元格按空白格统计。原文留在工作区，网关的 CSV 解析器只统计行数、列数、空白格数。没有本机路径、附件读取或公式执行权限。管理员关闭执行策略中的 `aggregate_data` 工具后，不可使用此查询。

```text
核对CSV行数
名称,数量
苹果,3
鸭梨,
```

两种任务均先由 DeepSeek 提议一次原生工具调用，再把原调用号与核准的统计值交给模型核对展示顺序，数值由本机按工具回执填入。需要至少两步模型预算，模型调用可能计费。两轮均不提供历史消息、原始单元格、凭据或服务地址。不能从普通对话、历史偏好或其他任务的回复推导出外部工具权限。外部查询不会将员工原话、身份、个人记忆或模型输出拼入请求。

## 运维接入

1. 按仓库部署流程升级至包含 [v24 迁移](./db/migrations/024-connectors.sql) 的版本。默认 [Compose 配置](./compose.yaml) 无需外部凭据。
2. 逐个审核来源及字段。由上游为每个工作区签发独立的**只读**令牌，在上游限制数据归属和可调用方法。只批准无副作用的聚合指标，禁止员工、订单、客户等标识字段。协议中的只读声明无法代替服务端权限。
3. 在受保护的 `.local/enterprise/` 目录写入以下三个文件，仅对部署用户和相应容器可读。不要把这些文件、原始响应或密钥提交到仓库。所有配置均为 UTF-8 JSON，每份最大 64 KiB。
4. 用 [显式覆盖配置](./compose.connectors.yaml) 启动相同版本的 portal、entry-a 和 entry-b。该配置只新增只读挂载，不修改网络或开放端口。原部署命令中的所有 `docker compose` 调用应一致使用 `docker compose -f compose.yaml -f compose.connectors.yaml`。配置改变后重新创建上述三个服务，并检查健康状态。
5. 管理员发现工具、核对名称、工作区、超时和字段，勾选后点 **保存工具授权**。员工调用时仍会逐项校验身份和远端协议。清单内容或空白改变后旧授权均不匹配，必须同步更新令牌文件的摘要并重新审核。

### 工具清单

`agent-connectors.json` 示例仅含合成数据。实际授权必须核对绑定表中的员工号和授权版本。`slotCode` 的 10 表示工作区 A，20 表示 B。每项工具只允许一个工作区授权给一名员工，同一员工不能重复出现。员工离职、换绑或授权版本变更后原授权失效。

```json
[
  {
    "id": "sales",
    "label": "销售汇总",
    "typeCode": 10,
    "url": "https://metrics.example.com/today",
    "remoteTool": null,
    "timeoutMs": 3000,
    "grants": [{"employeeId": "101", "authVersion": 1, "slotCode": 10}],
    "columns": [{"field": "count", "label": "笔数"}, {"field": "total", "label": "合计元"}]
  },
  {
    "id": "stock",
    "label": "库存汇总",
    "typeCode": 20,
    "url": "https://inventory.example.com/mcp",
    "remoteTool": "get_stock",
    "timeoutMs": 7000,
    "grants": [{"employeeId": "102", "authVersion": 1, "slotCode": 20}],
    "columns": [{"field": "count", "label": "件数"}]
  }
]
```

- 最多 16 项工具，每项 1 至 8 个映射字段。标识、展示名均须唯一。工具标识以小写英文字母开头，后续仅用小写字母、数字和下划线，总长最多 31。展示名限制为 1 至 24 个汉字、英文字母或数字。
- 仅允许固定公网 HTTPS 域名及固定路径。禁用任意端口、重定向、代理、用户信息、查询参数和 IP 字面量。重新连接时检查全部 A 记录，拒绝私网和特殊用途地址，锁定公网 IPv4，验证域名证书及对端地址后才发送请求。
- `timeoutMs` 是单次工具调用的总上限，500 至 8,000 毫秒，受任务剩余预算限制。响应最多 64 KiB，不接受压缩、非 JSON 回执或重复键。只读字段支持布尔值、绝对值小于十亿的整数及十进制字符串，最多 9 位整数和 6 位小数。金额使用字符串。丢弃所有未许可字段，缺项、空值、任意文本或超限均拒绝。
- 10 为 HTTP。固定 GET，`remoteTool` 为空值，映射响应顶层字段，例如 `{"count":8,"total":"20.00"}`。
- 20 为 MCP。仅支持协议 `2025-06-18` 的 Streamable HTTP JSON 响应。按顺序初始化、通知、发现、调用。`remoteTool` 以 `get_`、`list_`、`read_` 或 `query_` 开头。发现结果须在单页中唯一匹配已批准名称，声明 `readOnlyHint=true`、`destructiveHint=false`，参数模式须为禁止附加字段的空对象。只提取 `structuredContent`，忽略文本。暂不支持任意参数、分页、SSE 或其他协议版本。

### 按工作区隔离的令牌

在仓库根目录执行 `shasum -a 256 .local/enterprise/agent-connectors.json`，将输出中的 64 位小写十六进制摘要写入两个令牌文件。使用只读 Bearer 令牌，长度 16 至 1,024，仅限英文字母、数字和 `_.~-`。以下为占位文件，请替换占位内容。每个工作区只放本人获准的令牌，未获授权的工作区使用空的 `tokens` 对象。portal 不挂载外部令牌。

`connector-tokens-a.json`

```json
{"manifestHash":"<SHA256>","tokens":{"sales":"<A_READ_ONLY_TOKEN>"}}
```

`connector-tokens-b.json`

```json
{"manifestHash":"<SHA256>","tokens":{"stock":"<B_READ_ONLY_TOKEN>"}}
```

## 管理接口和回退

本机管理员会话使用 `GET /api/v1/agent-settings/connectors` 发现工具和 `PATCH` 同一路径保存完整勾选集合。两者都校验 `X-CSRF-Token`。请求不得附加查询参数。PATCH 仅接受 `configVersion`、`manifestHash` 和 `enabled`（工具标识数组），以 `application/json` 发送。成功响应为 `{"code":200,"data":{…},"message":"…"}`，`data` 包含这三个字段和已脱敏的 `items`。冲突返回 `40902`，必须重新发现并核对。写入与管理配置版本、审计共同提交。详情见 [共享契约](./packages/contracts/connectors.ts)。

取消勾选并保存可停用单项，空数组全部停用。授权变动将影响未完成任务的后续校验。中断后如已有完整检查点，恢复从原回执开始，不重复读取工具。回执不明时先核对原任务，不自动重试。若完全关闭外接功能，先在管理页全部停用并确认，再撤销上游凭据并用默认 Compose 重建服务，保留授权和审计记录。仅尚未产生授权和模板 35、36 使用记录的空闲 v24 可按 [回退脚本](./db/rollback-connectors.sql) 退回 v23。已有数据或更高版本采用前向修复。

## 隔离验证

```sh
npm run typecheck
node --test tests/gateway/connector-*.test.ts
node tests/web/connector-panel.ts
sh scripts/test-connectors.sh
docker compose -f compose.yaml -f compose.connectors.yaml config --quiet
```

集成脚本仅使用已存在的本地镜像、新建的内网 PostgreSQL、合成令牌及模拟模型和 HTTP 回执。协议测试使用模拟 MCP 传输。上游可达性、实际权限、真实模型和计费不在这些测试覆盖范围内。
