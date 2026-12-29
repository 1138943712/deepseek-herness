\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 23)<>23
       OR EXISTS(SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 24)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v24 到 v23 回退'; END IF;
END $$;
SELECT EXISTS(SELECT FROM app.schema_migration WHERE version_no=24) AS installed_connectors \gset
\if :installed_connectors
    SET LOCAL ROLE pilot_owner;
    \ir migrations/024-connectors-check.sql
    LOCK TABLE app.agent_run,app.chat_usage,app.agent_connector_policy IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
        IF EXISTS(SELECT FROM app.agent_connector_policy) OR EXISTS(SELECT FROM app.chat_usage WHERE template_version IN (35,36))
        THEN RAISE EXCEPTION '已有工具授权历史，请停用工具并保留策略与审计，采用前向修复'; END IF;
    END $$;
    DROP FUNCTION app.agent_connector_permitted(integer,text,text,integer,integer);
    DROP FUNCTION app.agent_connector_save(uuid,integer,text,text[]);
    DROP FUNCTION app.agent_connector_snapshot();
    DROP TABLE app.agent_connector_policy;
    COMMENT ON COLUMN app.chat_usage.template_version IS
    '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策，30=最终答案校验，31=批量生图意图，32=批量生图决策，33=以图生图决策，34=动态规划。';
    DELETE FROM app.schema_migration WHERE version_no=24;
\endif
COMMIT;
