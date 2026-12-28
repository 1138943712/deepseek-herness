# 试点数据库与受限作业

本目录用于独立 PostgreSQL 18 集群里的 `pilot` 数据库。迁移使用 `postgres`，对象归无登录权限的 `pilot_owner`。入口使用 `pilot_app`，作业使用 `pilot_worker`。两个运行角色均不能改绑定、读取审计或直接操作素材核验队列。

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

## 第四阶段的生图任务

[增量迁移 4](./migrations/004-image.sql) 由同一迁移入口安装，不回填旧素材。事务锁等待上限 5 秒，语句上限 30 秒。新增 4 张启用行级隔离的表，初始任务、尝试和证据均为空。每个试点账号各有 1 条额度策略。账号和素材继续沿用 v1，授权变更和已用次数在重入时保留。

- `app.image_task` 按员工、原会话摘要、原消息摘要和序号唯一。登记时明确指定阶段 10，模式、指纹和素材版本不可修改。后台按本人领取任务，更新条件须同时限定任务、阶段、执行编号及有效租约。数据库递增版本。停用同事务冻结阶段 10 的任务，释放领取信息，清除待发指令。旧单永不解冻，需由本人重新发起新消息。
- `app.check_image_quota()` 只读预检真实额度。登记提交前调用 `app.reserve_image(task_id,execution_id,attempt_id,account_ref,node_ref,request_digest,memory_refs)`。预检和预占均以 200 表示通过，42940 表示上限或名额不足，50340 表示无法核算。只有预占事务成功提交后才允许一次网络提交。预占核验本人的有效记忆编号、版本及租约，成功会清除指令并进入阶段 20。拒绝时调用方应将任务转为 50 / 20 并登记错误和审计。
- `app.image_attempt` 按任务只保留一笔尝试及单项费用。只可追加 `app.image_evidence` 后再绑定账号内唯一原单号。尝试和证据均按员工隔离，缺少原单号只能待核对，不能取得新的付费提交权。已绑定原单和已确认费用不能覆盖。实付和预占按原业务日期归集，统计有效金额用 `COALESCE(cost,reserved_cost)`，两者均空时另计未知笔数。
- `app.image_quota` 只允许运维修改。每名员工锁同一行，按上海自然日和自然月核算。两个账号初始各限日 1 次、月 1 次。按试点约定，两项人民币金额限制显式关闭，费用未知时记 NULL。调整要递增版本，任一上限为 0 表示禁止，启用金额限制前须设置可靠单次上界，超出预占时保留实付并暂停。原验收批次另以每名员工全期 1 次的唯一索引限制 R01、R02，A 仅文生图、B 仅参考图。具体请求和参考图授权由受信后台校验。模拟单不占用真实名额。恢复旧快照前仍需在库外核对已付费记录，不允许凭旧库剩余量开放真实提交。
- 停用后只有受信后台的原单核对事务同时设置本人身份和 `set_config('app.reconcile','1',true)` 时才能读取阶段 20、30、40 的任务、尝试和回执。已保存私有文件后，在该事务调用 `app.archive_disabled_image(task_id,execution_id,asset_id,public_id,sha256,byte_size,width,height)`。函数只对本人归档中的确证原单生效，检查有效租约、登记素材及成功状态，不开放素材读取。普通访问继续执行既有启用和授权版本检查。

运行 `node --test tests/database/image-codes.test.ts` 核对共享字典、列约束和中文注释。运行 `sh scripts/test-image-db.sh` 验证[状态、隔离和计费](../tests/database/image.sql)、重新安装、带数据升级、迁移中断、双进程名额争用和回退保护。脚本只创建并清理无外网的临时数据库，使用合成数据、临时凭据，全程无服务商调用。

停写并备份后，只有 v4 未产生记录且额度未调整时，才能运行 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback-image.sql` 撤回 v4。回退后保留 v3 的记忆、素材和授权。已产生任务、尝试或回执时保持停发，保留现有版本，核对原单后前向修复。

## 停用账号的在途失败处理

[增量迁移 5](./migrations/005-image-failure.sql) 增加受限函数，不修改已存数据。普通策略对停用账号隐藏所有结束任务。核对进程设置本人身份和事务级 `app.reconcile=1` 后，可在持有有效租约时调用 `app.fail_disabled_image(task_id,execution_id,reason)`。只有在提交前确认因撤权或配置不可用而未发出，或已有原单且服务商明确拒绝时，才记录失败并在同一事务追加审计。回执不明时继续按原单核对。

停止依赖该函数的后台并保留恢复点后，可执行 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback-image-failure.sql` 退回 v4。任务、成品、额度与审计原样保留。需回退到更早版本时再按上节的空任务限制执行。

## 普通对话用量

[增量迁移 6](./migrations/006-chat-usage.sql) 在 v5 基础上增加启用行级安全的 `app.chat_usage`，初始为空。保留现有消息收据、记忆、图片和授权，历史模拟对话不回填。升级前停发并核对备份，使用同一迁移入口。锁等待上限 5 秒，语句上限 30 秒。

每次真实普通对话按员工和原事件摘要登记。先在本人的短事务内写入 10（已登记待核实），确认新增一行并提交后才可调用模型。冲突不外发。返回后复核授权，仅可从 10 更新到 20（已完成）或 30（失败或结果不明）一次。不保存正文，输入和输出 token 数分别计量。费用未返回时为 NULL。用量未知、客户端断开和服务重启均不得自动重发。

[备份脚本](../scripts/pilot-backup.ts) 识别 v5 的 16 张表和 v6 的 17 张表，存在待核实登记时暂停切换。[隔离演练](../scripts/pilot-restore-drill.ts) 还原 v5 快照后会执行 v6 迁移，核对前五版及原表摘要，并要求新增用量表为空。已有普通对话登记时应使用最新 v6 恢复点。

停止依赖该表的服务并核对恢复点后，只有空表可通过 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback-chat-usage.sql` 回退到 v5。有数据时保留 v6 并向前修复。运行 `node --test tests/database/chat-codes.test.ts` 检查状态字典，运行 `sh scripts/test-image-db.sh` 在独立测试库复查[聊天用量隔离](../tests/database/chat.sql)、v5 升级中断与重入、并发登记和降级保护。

## 本人自助真实生图

[增量迁移 7](./migrations/007-image-scope.sql) 引入 `app.image_task.request_scope_code`。原记录和未传该字段的任务均为 NULL，继续按原模拟或验收规则处理。只有新建真实任务可登记 20（本人自助真实生图），登记后用途不可修改。员工、原会话、原消息与输出序号仍使用原唯一键，切换用途不能重复提交。

升级前停发、确认无在途任务并备份。迁移会重建原验收批次的唯一索引，锁等待上限 5 秒，单条语句上限 30 秒。已有未知批次会阻止升级。迁移无额度变更或任务回填。新安装仍为初始额度版本 1，自助预检拒绝。部署兼容的受理端和作业后，再为已授权员工分别显式升版并设置四项限制。本人自助不限次数和金额时，日、月次数与日、月金额均为 NULL，保持逐单用量与实付记录，未知费用为 NULL。原验收名额不会恢复。

`app.check_self_image_quota()` 要求当前员工启用、额度版本大于 1 且额度核算通过。返回 200 表示可登记，42940 表示达到上限，50340 表示没有有效配置或无法核算。`app.reserve_image(...)` 沿用七参数，按已登记用途决定批次。在同一事务中核对本人授权、租约、素材和记忆版本，锁定本人的额度，登记唯一尝试和审计。A、B 都可文生图或使用自己的参考图。已有原验收记录不消耗自助名额，日月核算仍包含全部真实尝试。

运行 `node --test tests/database/image-scope.test.ts` 核对字典，运行 `sh scripts/test-image-db.sh` 验证[双账号隔离和用量](../tests/database/image-scope.sql)、v6 升级冲突回滚、并发额度和降级保护。停写并确认恢复点后，未登记任何自助任务时可运行 `psql -X -U postgres -d pilot -v ON_ERROR_STOP=1 -f /opt/pilot/db/rollback-image-scope.sql` 回退到 v6，额度及历史任务不变。已有自助记录时保留 v7 并向前修复。

## 生图模板版本

[增量迁移 8](./migrations/008-image-template.sql) 为 `app.reserve_image` 增加第八个参数 `p_template_version`。七参数调用仍记录版本 1。版本 2 仅用于模拟或本人自助文生图。提交权、额度、原单、模板版本和审计在同一事务登记。历史任务保留原版本，应用角色不能直接修改它。升级时先备份，确认业务空闲，运行 `docker compose run --rm --no-deps migrate`，再启动新版入口和工作区。

备份和隔离恢复兼容 v5 至 v11。运行 `sh scripts/test-image-db.sh` 检查原订单、双账号隔离、版本约束、并发和回退。切回旧入口并停止写入后，只有全部历史尝试均为版本 1 才能用[回退脚本](./rollback-image-template.sql)退到 v7。已有版本 2 时，保留数据库 v8 或更新版本，旧入口可继续使用七参数函数。

## 无回执任务的人工核对

[增量迁移 9](./migrations/009-image-review.sql) 增加 `app.image_task.reviewed_at`。核对服务商账户、模型、提交时间、单笔明细和账单后，未匹配原单时由运维在本人事务中调用 `app.review_image_receipt(p_task,p_attempt,p_account)`。保留原始尝试、未知结果和未知费用，同时登记核对时间及审计。业务角色不能写入核对结论。晚到的原单凭据可唤醒原任务，清除本次核对标记并按原节点继续查单。

先执行迁移再启动新版入口。已核对且没有新增证据的任务可随备份恢复，独立账本仍逐单核对。只有没有核对记录时才能在停止写入后用[回退脚本](./rollback-image-review.sql)退回 v8。

## 对话模型逐步计量

[增量迁移 10](./migrations/010-chat-steps.sql) 将 `app.chat_usage` 主键扩为 `(employee_id, event_key, step_no)`。步骤 1 至 5 分别记录同一原消息发出的各次模型请求。历史行和省略步骤的旧调用均使用 1。原消息仍按员工和事件去重，每步先登记再外发，结算时核对同一步骤和状态 10。每个事件最多一笔待核实登记，失败或结果未知时停止本轮。

升级前停写、确认无在途调用并备份，记下用量表行数。运行 `docker compose run --rm --no-deps migrate`，锁等待上限 5 秒，语句上限 30 秒。核对原行数、步骤默认值和既有用量，再启动新版网关。旧恢复点仅在比对历史第一步时忽略新增列。已有后续步骤须使用包含这些记录的恢复点。

停止写入并核对恢复点后，所有记录均为第一步时，可用[回退脚本](./rollback-chat-steps.sql)恢复 v9 主键。已有多步记录时保留 v10，向前修复。运行 `sh scripts/test-image-db.sh` 验证旧数据升级、重复执行、授权隔离、步骤范围、并发登记和降级保护。

## 多参考图、画幅、归档恢复和成品质检

[增量迁移 11](./migrations/011-image-studio.sql) 在任务上保存画幅和归档恢复次数。第一张参考图沿用原字段，其余两张按顺序写入 `app.image_reference`，校验本人素材及摘要。新任务同事务可登记一条 `app.image_quality`，历史任务不补跑。质检只在原单成功归档后领取，结束、任务失败或账号停用时清除临时要求。业务角色无权重开质检或替换已登记的参考图。每个原单只在归档阶段逐次记录自动恢复，累计最多三次。

停写、核对在途任务与备份后，先运行 `docker compose run --rm --no-deps migrate`，核对任务行数、画幅默认值 10 和恢复次数 0，再启动新版入口。备份包含两张新表，存在待检查或检查中的任务时暂停备份。对比旧恢复点时只忽略升级新增的默认值和空表。出现非默认画幅、恢复计数、附加参考图或质检记录后，保留 v11 向前修复，不可丢弃新数据。无上述记录时可在停写后使用[回退脚本](./rollback-image-studio.sql)退到 v10，再启动旧入口。运行 `sh scripts/test-image-db.sh` 验证安装、回退、旧数据升级及双账号权限。
