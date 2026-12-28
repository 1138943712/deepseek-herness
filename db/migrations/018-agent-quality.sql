-- 仅扩展事件字典和模板 30 的步号。沿用 v16 串行唯一索引和批次保护，不改权限或原账本。
LOCK TABLE app.agent_run,app.chat_usage,app.agent_step_event IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
END $$;
DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=17)
       OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.agent_step_event'::regclass
           AND conname='ck_agent_step_kind' AND contype='c' AND convalidated
           AND pg_get_expr(conbin,conrelid)='(kind_code = ANY (ARRAY[10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250]))')
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass
           AND attname='kind_code' AND attnotnull AND NOT atthasdef AND atttypid='smallint'::regtype
           AND col_description(attrelid,attnum)='事件类型。10=工具完成，20=纠错，30=重新规划，40=只读重试，50=参数异常，60=权限拒绝，70=超时，80=待核实，90=服务不可用，100=输出异常，110=重复调用，120=预算耗尽，130=缺少上下文，140=已取消，150=版本失效，160=模型完成，170=工具回执结构异常，180=非空参数，190=重复调用，200=多项调用，210=工具不匹配，220=分派不完整，230=结构化答复异常，240=自主协作，250=本地完成。无默认值，不能为空。')
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass
           AND attname='step_no' AND col_description(attrelid,attnum)='任务步骤序号。外发时对应本轮模型请求序号，纯本地任务从 1 开始。范围 1 至 12，无默认值，不能为空。')
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass
           AND attname='template_version' AND col_description(attrelid,attnum)='对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策。')
    THEN RAISE EXCEPTION 'v17 协作步骤约束、事件字典或模板注释不匹配'; END IF;
END $$;

ALTER TABLE app.agent_step_event DROP CONSTRAINT ck_agent_step_kind;
ALTER TABLE app.agent_step_event ADD CONSTRAINT ck_agent_step_kind
    CHECK(kind_code IN (10,20,30,40,50,60,70,80,90,100,110,120,130,140,150,160,170,180,190,200,210,220,230,240,250,260,270,280,290));
COMMENT ON COLUMN app.agent_step_event.kind_code IS '事件类型。10=工具完成，20=纠错，30=重新规划，40=只读重试，50=参数异常，60=权限拒绝，70=超时，80=待核实，90=服务不可用，100=输出异常，110=重复调用，120=预算耗尽，130=缺少上下文，140=已取消，150=版本失效，160=模型完成，170=工具回执结构异常，180=非空参数，190=重复调用，200=多项调用，210=工具不匹配，220=分派不完整，230=结构化答复异常，240=自主协作，250=本地完成，260=已保存任务约束，270=答案校验通过，280=答案校验修正，290=答案需要澄清。无默认值，不能为空。';
COMMENT ON COLUMN app.chat_usage.template_version IS '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策，30=最终答案校验。';

ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step
    CHECK (template_version<>30 OR step_no IN (2,4));
COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
    '最终答案校验为串行请求，仅可登记在第 2 或第 4 步。';
INSERT INTO app.schema_migration(version_no) VALUES (18);
