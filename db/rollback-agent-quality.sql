\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 17)<>17
       OR EXISTS (SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 18)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v18 到 v17 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=18) AS installed_quality \gset
\if :installed_quality
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_run,app.chat_usage,app.agent_step_event IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
    END $$;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.agent_step_event WHERE kind_code IN (260,270,280,290))
           OR EXISTS(SELECT FROM app.chat_usage WHERE template_version=30)
        THEN RAISE EXCEPTION '已记录新版事件或模板 30 用量，请保留 v18 和兼容读端'; END IF;
    END $$;
    ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_quality_step;
    ALTER TABLE app.agent_step_event DROP CONSTRAINT ck_agent_step_kind;
    ALTER TABLE app.agent_step_event ADD CONSTRAINT ck_agent_step_kind
        CHECK(kind_code IN (10,20,30,40,50,60,70,80,90,100,110,120,130,140,150,160,170,180,190,200,210,220,230,240,250));
    COMMENT ON COLUMN app.agent_step_event.kind_code IS '事件类型。10=工具完成，20=纠错，30=重新规划，40=只读重试，50=参数异常，60=权限拒绝，70=超时，80=待核实，90=服务不可用，100=输出异常，110=重复调用，120=预算耗尽，130=缺少上下文，140=已取消，150=版本失效，160=模型完成，170=工具回执结构异常，180=非空参数，190=重复调用，200=多项调用，210=工具不匹配，220=分派不完整，230=结构化答复异常，240=自主协作，250=本地完成。无默认值，不能为空。';
    COMMENT ON COLUMN app.chat_usage.template_version IS '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策。';
    DELETE FROM app.schema_migration WHERE version_no=18;
\endif
COMMIT;
