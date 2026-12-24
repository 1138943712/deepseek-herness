# 试点数据库与受限作业

本目录用于独立 PostgreSQL 18 集群里的 `pilot` 数据库。迁移使用 `postgres`，对象归无登录权限的 `pilot_owner`。入口使用 `pilot_app`，作业使用 `pilot_worker`。两个运行角色均不能改绑定、读取审计或直接操作任务表。

## 初始化与复查

从迁移容器内执行，连接目标由容器配置指定。客户端须能读取只读凭据 `/run/secrets/db_app` 和 `/run/secrets/db_worker`。不要启用 SQL 回显或把凭据放入命令行。

```sh
psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/migrate.sql
```

迁移使用事务和互斥锁，遇到已有同名角色或未管理的同名模式时中止。重入会检查迁移版本、角色和行级安全策略的启用状态，并按挂载的凭据更新密码，保留现有授权状态和数据。首次安装收回当前库向所有人开放的临时建表权限。

在独立空白测试集群可直接执行以下演练。测试容器内保留仓库的 `db/`、`tests/database/` 相对布局。演练包含安装、重入、空库回退、重复回退、重装以及两轮连接复用测试。

```sh
psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/tests/database/reinstall.sql
```

已安装的试点库只执行以下隔离检查。保持两名员工启用，在没有其他测试写入的时段运行。测试会短暂锁定绑定行，全部样例写入都在同一事务回滚。执行时在同一连接切换到实际的应用和作业角色。

```sh
psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/tests/database/rls.sql
```

## 调用边界

- 业务操作先开启显式事务，用同一连接执行参数化的 `SELECT set_config('app.employee_id', $1, true)` 和 `SELECT app.binding_active($1)`。后一条的参数为登录会话中的授权版本。结果必须为真，共享行锁保持到提交或回滚。不要在持锁时等待网络。
- 行级安全策略可以拦住遗漏员工条件的查询。连接所属的后台仍负责鉴权，不能直接把前端传来的编号写入事务设置。绑定表只提供调度和鉴权所需的列。
- `app.audit(uuid, integer, integer, text, integer)` 依次接收请求号、动作码、结果码、数字编号或 UUID、业务原因码。无对象或无错误传 NULL。未知账号只允许记录不带对象的失败登录。成功操作与审计同事务提交，已回滚的拒绝在独立事务记录。
- 由授权管理员在事务中更新 `app.employee_binding.status_code`。停用和启用分别使用 20 和 10。每次状态实际变化都递增授权版本并追加审计，停用时冻结旧任务，重新启用不会解冻。
- 每次插入素材都登记一个模拟核验任务。作业从绑定清单轮转领取，按当前员工和版本检查素材索引，核验结果与执行记录同事务提交。作业不读取 PNG 文件，也没有调用模型或服务商的路径。`node dist/apps/worker/main.js --once` 在作业容器内运行到队列无可领取任务，不传参数则常驻。

## 空库回退

先停止业务写入并确认恢复点。在尚无业务记录也未改变初始授权的试点空库，使用 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback.sql`。回退删除本版本的表、函数、模式和专用角色，恢复新建库默认的临时建表权限。已经有素材或审计记录时脚本会拒绝回退。此时保留数据并采用兼容版本或新迁移修正。

## 第三阶段的记忆迁移

[增量迁移 2](./migrations/002-memory.sql) 由 `migrate.sql` 自动应用，空库和已有 v1 数据使用相同入口。首版账号停用日期根据授权审计补齐。只在员工授权事务内读写记忆，版本改写使用新行。遗忘时删除该员工该编号的全部版本，数据库同步清理使用记录、证据及共享摘录，永久保留无正文的去重收据和逐条撤回标记。

受限作业以 `pilot_worker` 身份定时调用 `SELECT app.prune_memory()`。函数返回直接删除的版本与清空的过期摘录数量，级联处理不重复计数。检查 30 天未确认的待观察记录、30 天的原话摘录和连续停用 7 天的账号。重新启用前补处理超期项。

在无记忆数据且两名员工启用的独立测试库执行 [memory.sql](../tests/database/memory.sql) 验证双账号同号、历史撤回与清理期限，所有写入回滚。[reinstall.sql](../tests/database/reinstall.sql) 另含重装、带 v1 业务记录升级和重入。停止相关服务后，只有五张记忆表全部为空时，才可通过 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback-memory.sql` 撤回 v2，保留 v1。若需要继续撤回 v1，再按上节空库条件执行。

## 整理任务和用量

[增量迁移 3](./migrations/003-review.sql) 在 v2 之后建立整理任务与逐次用量。业务层仅提交本地过滤后的候选对象。数据库限制为 1 至 16 项，处理中的任务必须有租约，完成、跳过、失败和取消都必须清空候选和租约。停用账号会在同一事务中取消未结束的任务。重新启用不会恢复旧任务。用量以尝试序号去重，未确认的 token 数和费用保存为 NULL。

[review.sql](../tests/database/review.sql) 在没有整理任务的独立测试集群执行，使用合成候选并回滚全部写入。它验证状态、授权、计量和清除规则，不连接模型。完整的 [reinstall.sql](../tests/database/reinstall.sql) 同时验证带 v2 数据的升级。停止整理服务并确认两张表都为空后，使用 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback-review.sql` 单独撤回 v3，保留 v2 和 v1。已存在任务或用量时保留数据并向前修复。
