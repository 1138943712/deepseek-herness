# SQL 开发规范

**PostgreSQL 18 · 评审稿 · 2026-12-24**

适用于本项目自建的业务表、索引、查询、迁移和回填脚本。已明确的要求是 **SQL 枚举必须使用数字，必须有注释**。以下字段类型、编号方案、检查方式及其他约定供评审。示例只说明规则，不创建项目的正式表。

## 1. 枚举如何定义

一列枚举应让接手的人能在数据库里直接查到“允许写哪些值”和“每个值代表什么”。以个人记忆的版本状态为例，列定义使用 `status_code smallint NOT NULL`，约束为 `CHECK (status_code IN (10, 20, 30, 40))`。数据库中应能读到下面这条列注释。

> 记忆版本状态。10=待观察，20=生效，30=停用，40=已被替代。无默认值，写入时明确指定。

| 规则 | 评审时如何检查 |
| --- | --- |
| 只存整数编码 | 优先用 `smallint`，超出范围改用 `integer`。不用 PostgreSQL 原生 `ENUM`、字符串、浮点数或字符串数字表示枚举 |
| 注释随库保存 | 用 `COMMENT ON COLUMN` 写中文业务含义、完整的数字与名称映射、默认值和空值语义。只有 SQL 行注释、代码注释或文档字典均不合格 |
| 在库内限制取值 | 固定集合用命名的 `CHECK (字段 IN (...))`。必填枚举另加 `NOT NULL`。使用枚举字典表时用整数外键，列注释同时写明字典来源和码值映射，字典逐码保存中文含义 |
| 编码长期稳定 | 建议从 10 开始按 10 递增预留空位。数字只标识含义，不能用大小判断业务顺序。不得根据声明顺序自动编号，不改旧码含义，不复用废码 |
| 未知与空值分开 | 没有默认值时显式写入。确有“未知”状态就分配独立编码。不得把 0、空串或 NULL 当作通用兜底。允许 NULL 时必须说明它代表什么 |
| 统一更新 | 同一变更同步更新数据库约束或字典、列注释、应用常量、接口映射、显示文案和测试。旧版本仍在运行时按第 6 节分阶段兼容 |

**双值状态也属于枚举。** “启用、停用”用两个整数码。只有纯粹的真假属性才可用 `boolean`，例如“是否已发送通知”。模型标识 `gpt-image-2.6` 和外部任务号是外部标识符，按原文保存。服务商返回的状态由适配器转成内部数字码后再写业务字段。

### 首版数据字典

下表是评审阶段的业务枚举登记表，数字含义只在所属字典内解释。每行给出数据库字段、共享契约字段、完整码表和使用边界。内部字段仅在有需要且有权限时对外返回。执行模式由后台写入，客户端不得自行指定。

| 数据库字段 / 契约字段 | 建议取值 | 使用边界 |
| --- | --- | --- |
| 记忆版本状态 `status_code` / `statusCode` | 10 待观察，20 生效，30 停用，40 已被替代 | 召回只取 20。删除时按设计清理版本与摘录，不能用停用代替删除 |
| 生图输入方式 `input_type_code` / `inputTypeCode` | 10 文生图，20 参考图生图 | 20 必须有本人获准使用的参考素材 |
| 生图执行阶段 `stage_code` / `stageCode` | 10 已登记，20 提交中，30 核对中，40 归档中，50 已结束 | 记录工作进度。不能以“已收到任务号”判定成功 |
| 生图结果 `result_code` / `resultCode` | 10 成功，20 明确失败，30 结果未知 | 正常处理且尚无结果时为 NULL。30 表示无法确认服务商是否受理或完成，需核对原单，禁止自动重画 |
| 执行模式 `execution_mode_code` / `executionModeCode` | 10 模拟，20 真实 | 登记时确定，禁止通过切换环境将模拟单升级成真实单 |
| 审计动作 `audit_action_code` / `auditActionCode` | 10 登录，20 退出，30 权限变更，40 记忆变更，50 素材访问，60 生图提交，70 原单核对，80 额度与结算，90 运维变更，100 审计查阅 | 结合资源类别、动作详情和变更字段判断具体操作。新增固定子类也使用数字枚举 |
| 审计结果 `audit_outcome_code` / `auditOutcomeCode` | 10 成功，20 拒绝，30 异常，40 待核对 | 只描述本次操作，与生图结果分开，例如查单成功时生图结果仍可能未知 |

数字错误码由[接口错误码字典](./接口与前端交互规范.md)集中登记，不重复分配。若保存 `failure_code`，用 `integer`，列注释写明允许的错误码与含义、默认 NULL 和适用范围。冻结时间是时间点，`isReconciling` 是查询时计算的真假值，均不作为新阶段。

实施时在 `packages/contracts/` 按字典键集中维护显式整数、中文名称、适用字段、默认与空值语义、引入版本和停用版本。这里的字段名和版本示例只定义规范。逐表登记实际模式、表名和列名，同一字典可绑定多列。构建时生成或核对文档、前端显示和接口校验。已发布的数据库迁移原样保留，用新迁移同步约束及列注释。

新增、改名或停用时，检查“字典键与数字码”唯一、无缺失中文名称、旧码含义不变。对照数据库允许值、`COMMENT ON COLUMN`、共享常量及显示文案。任何漏码、多码、重号或含义冲突都要阻止发布，兼容期允许的差异须在迁移计划中逐项注明。

不合格示例包括 `status varchar(16) DEFAULT 'active'`、`status char(2) DEFAULT '20'`、`status smallint` 只有“状态”两字注释，以及约束允许 40、注释却只写到 30。SQL 查询使用明确的码值并说明含义，业务代码通过具名常量引用。

## 2. 表、字段与注释

- 表、列、索引、约束采用小写 `snake_case`，避免保留字、混合大小写和含糊的 `type`、`value`。主键、外键、唯一约束、检查约束、普通索引和唯一索引分别以 `pk_`、`fk_`、`uq_`、`ck_`、`idx_`、`ux_` 开头。
- 每张业务表用 `COMMENT ON TABLE` 说明一行代表什么。**每个字段都写中文列注释**，说明业务含义及必要的单位、来源、默认值、空值或时区。复杂索引和约束说明保护的业务规则。注释中不得写凭据或真实私人数据。
- 每张表声明主键。内部编号建议用 `bigint` 或 `uuid`，同一标识在父子表保持类型一致。外部标识保留前导零。跨 JavaScript 边界的 `bigint` 编号使用十进制字符串，枚举仍传数字。
- 时间点用 `timestamptz`，业务日期用 `date`。注明报表时区，时间段使用左闭右开区间。金额用精确的 `numeric(p,s)` 或整数最小单位，注明币种和单位。未返回的费用为 NULL，真实零费用才记 0。
- 查询、授权、关联、排序所需字段使用明确的列。扩展数据可放 `jsonb`，不能借此绕过数字枚举、外键、权限或注释要求。

## 3. 完整示例与注释自查

以下例子可在隔离测试库单独执行。临时表只演示版本、状态、注释和唯一性。正式表还需按第 4 节配置身份、外键和权限。脚本末尾回滚。

```sql
BEGIN;

CREATE TEMP TABLE demo_memory_version (
    employee_id bigint NOT NULL,
    memory_id bigint NOT NULL,
    version_no integer NOT NULL,
    status_code smallint NOT NULL,
    rule_text text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT pk_demo_memory_version
        PRIMARY KEY (employee_id, memory_id, version_no),
    CONSTRAINT ck_demo_memory_version_no CHECK (version_no > 0),
    CONSTRAINT ck_demo_memory_version_status_code
        CHECK (status_code IN (10, 20, 30, 40)),
    CONSTRAINT ck_demo_memory_version_rule_text CHECK (btrim(rule_text) <> '')
);

COMMENT ON TABLE demo_memory_version IS '个人记忆版本示例，每行是某员工一条记忆的一个版本。';
COMMENT ON COLUMN demo_memory_version.employee_id IS '所属员工编号，由后台根据已认证身份填写。';
COMMENT ON COLUMN demo_memory_version.memory_id IS '员工范围内的记忆编号，同一规则的不同版本沿用此编号。';
COMMENT ON COLUMN demo_memory_version.version_no IS '版本号，从 1 开始，在同一员工的同一记忆内递增。';
COMMENT ON COLUMN demo_memory_version.status_code IS
    '记忆版本状态。10=待观察，20=生效，30=停用，40=已被替代。无默认值，写入时明确指定。';
COMMENT ON COLUMN demo_memory_version.rule_text IS '经过过滤和复核的规则正文，不保存整段对话。';
COMMENT ON COLUMN demo_memory_version.created_at IS '版本创建时间，默认为当前事务开始时间，展示时转换为业务时区。';

CREATE UNIQUE INDEX ux_demo_memory_version_active
    ON demo_memory_version (employee_id, memory_id)
    WHERE status_code = 20;
COMMENT ON INDEX ux_demo_memory_version_active IS '每名员工的每条记忆最多只有一个生效版本。';

-- 自查结果应为零行。检查正式表时将目标替换为带模式名的表。
WITH target AS (
    SELECT 'pg_temp.demo_memory_version'::regclass AS relid
)
SELECT '表' AS object_type, relid::text AS object_name
FROM target
WHERE NULLIF(btrim(obj_description(relid, 'pg_class')), '') IS NULL
UNION ALL
SELECT '列', a.attname::text
FROM target t
JOIN pg_attribute a ON a.attrelid = t.relid
WHERE a.attnum > 0 AND NOT a.attisdropped
  AND NULLIF(btrim(col_description(t.relid, a.attnum)), '') IS NULL;

ROLLBACK;
```

自查 SQL 只能发现空注释。还要比对允许值与注释映射，逐个写入合法码，再验证非法码 99、必填列的 NULL、同员工同规则的第二个生效版本均被拒绝。另一员工可用相同记忆编号。版本替换时，在同一事务中先锁定规则并校验旧版本，再将旧版设为已被替代，写入新版。

### 生图阶段与结果一起校验

正式任务表必须同时约束 `stage_code` 和 `result_code`。以[生图任务表](./异步任务与生图适配规范.md)的 7 种组合为准。下面的临时表只演示两个字段的关系，省略员工等业务列。最外层的 `IS TRUE` 很重要，[PostgreSQL 的 CHECK](https://www.postgresql.org/docs/18/ddl-constraints.html) 也允许表达式结果为 NULL，直接写相等判断可能放过“已结束但结果为空”。

```sql
BEGIN;

CREATE TEMP TABLE demo_image_state (
    id bigint GENERATED ALWAYS AS IDENTITY,
    stage_code smallint NOT NULL,
    result_code smallint,
    CONSTRAINT pk_demo_image_state PRIMARY KEY (id),
    CONSTRAINT ck_demo_image_state_stage CHECK (stage_code IN (10, 20, 30, 40, 50)),
    CONSTRAINT ck_demo_image_state_result CHECK (result_code IN (10, 20, 30)),
    CONSTRAINT ck_demo_image_state_pair CHECK ((
        (stage_code IN (10, 20, 30, 40) AND result_code IS NULL)
        OR (stage_code = 30 AND result_code = 30)
        OR (stage_code = 50 AND result_code IN (10, 20))
    ) IS TRUE)
);
COMMENT ON TABLE demo_image_state IS '生图任务阶段与结果示例，每行表示一个任务的当前状态。';
COMMENT ON COLUMN demo_image_state.id IS '示例任务编号，由数据库生成。';
COMMENT ON COLUMN demo_image_state.stage_code IS '执行阶段。10=已登记，20=提交中，30=核对中，40=归档中，50=已结束。无默认值，不能为空。';
COMMENT ON COLUMN demo_image_state.result_code IS '执行结果。10=成功，20=明确失败，30=结果未知。默认 NULL 表示尚无结果。';
COMMENT ON CONSTRAINT ck_demo_image_state_pair ON demo_image_state IS '结果未知仅可处于核对中，已结束必须有明确结果，其余组合见约束。';

ROLLBACK;
```

迁移前先按两列分组核对历史数据，非法组合逐单查证，不得推测为失败或重新提交。联合约束只校验当前行。阶段变更还须在更新条件中核对原状态、版本、执行权和业务证据，例如缺少有效素材时禁止直接写成功。

## 4. 员工隔离和关联完整性

1. 员工私有表都要有非空 `employee_id`。查询、更新、删除、连接、计数、导出和异步处理都按可信身份限定范围。不能用页面传来的员工编号切换身份。
2. 同一员工内的关联带上归属列。例如任务用 `(employee_id, asset_id)` 引用素材表的唯一键 `(employee_id, id)`。只校验素材 ID 存在无法保证它属于同一员工。外键检查不替代业务授权。
3. 私有业务表启用 RLS。运行角色不拥有表，不授予超级用户、`BYPASSRLS`、DDL 或 `TRUNCATE` 权限。读和更新目标用 `USING` 限定，新增和更新后的行用 `WITH CHECK` 校验。后台仍须显式检查员工归属。
4. 进入显式事务后，在同一连接用参数化的 `set_config('app.employee_id', $1, true)` 设置员工上下文。缺少或为空时拒绝访问。提交或回滚后才归还连接。按 A、B、无身份顺序复用连接，验证读、写和改归属均不能越权。
5. [后台调度](./权限与数据安全规范.md)从受限绑定清单取得可信员工编号，再逐员工开启事务领取任务。业务表不对调度器提供无身份全表读取权限，不向任务进程授予迁移角色。
6. 删除记忆应能清理规则、版本与摘录。历史生图任务可保留必要的编号和版本证据，不能因强外键阻塞遗忘，也不能级联删掉已归档图片。

## 5. 查询、索引和事务

- 业务查询显式列出返回字段，值用驱动参数绑定。动态列名、排序方向和表名从允许集合选取。禁止拼接用户输入。批量更新或删除前先用同样条件核对行数及样本。
- 分页使用稳定的唯一排序，例如按 `created_at DESC, id DESC`。游标包含全部排序键并保留时间精度。统计前明确一行代表什么，多组一对多明细先分别聚合再连接。
- 根据真实过滤和排序设计索引。例如员工任务列表常按时间倒序，可评估 `(employee_id, created_at DESC, id DESC)`。校验执行计划和写入成本，避免重复建立主键、唯一约束已提供的索引。
- 更新状态时带上员工、记录编号、预期旧状态或版本，并核对影响行数。零行时检查冲突或归属，不能直接覆盖。数据库唯一约束负责并发去重。
- 使用短事务。先提交任务登记再调用外部服务，禁止持锁等待模型或下载。数据库事务重试必须能确认上次已回滚，不能顺带重放外部请求。

## 6. 迁移、回填与验收

按[安装、升级和回退顺序](./部署与运维规范.md)选择路径。空库先确认 PostgreSQL 就绪，再初始化表、权限和策略。存量升级先做兼容性核对，禁止以重新初始化替代迁移。

1. **先核对。** 记录目标库版本、迁移版本、实际对象定义、数据量、空值和重复项。发布过的迁移保留原样，用新迁移修正。不同环境的同名对象必须核对定义。
2. **先兼容再收紧。** 扩展枚举时先让读取方识别新码，数据库约束和注释同步放宽，再启用新写入。撤销旧码时先停写、查历史引用、分批回填并核对，再收紧约束。旧码保留原义。
3. **控制锁和批次。** 大表新增检查约束或外键时评估 `NOT VALID` 和后续 `VALIDATE CONSTRAINT`。并发建索引单独安排在事务块外，失败后检查索引有效性。回填按稳定键分批，保存进度，检查并发漏项。
4. **明确停点。** 事先写明预期行数、锁等待上限、恢复点和回退路径。数量异常、锁等待超限或核对不一致时停止。不可逆变更需有可验证的恢复或前向修复方案。
5. **交付证据。** 在隔离库覆盖空库初始化、旧数据升级、中断恢复、再次启动、非法枚举、缺失注释、并发写入和跨账号访问。记录实际引擎版本和未验项，按 [AGENTS.md](./AGENTS.md) 同步提交迁移、测试和[修改记录](./CHANGELOG.md)。

参考 PostgreSQL 18 官方文档中的[数值类型](https://www.postgresql.org/docs/18/datatype-numeric.html)、[对象注释](https://www.postgresql.org/docs/18/sql-comment.html)、[表约束](https://www.postgresql.org/docs/18/ddl-constraints.html)、[行级安全](https://www.postgresql.org/docs/18/ddl-rowsecurity.html)、[表结构变更](https://www.postgresql.org/docs/18/sql-altertable.html)和[索引创建](https://www.postgresql.org/docs/18/sql-createindex.html)。
