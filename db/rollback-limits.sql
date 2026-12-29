\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 26)<>26
       OR EXISTS(SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 27)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v27 到 v26 回退'; END IF;
END $$;
SELECT EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) AS installed_limits \gset
\if :installed_limits
    SET LOCAL ROLE pilot_owner;
    \ir migrations/027-limits-check.sql
    LOCK TABLE app.agent_run,app.chat_usage,app.agent_limits IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
           OR EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_limits)
           OR EXISTS(SELECT FROM app.chat_usage WHERE step_no>12)
           OR EXISTS(SELECT FROM app.agent_run WHERE step_no>12)
           OR EXISTS(SELECT FROM app.agent_policy WHERE max_steps>12)
           OR EXISTS(SELECT FROM app.agent_step_event WHERE step_no>12)
        THEN RAISE EXCEPTION '存在在途请求或策略变更，须保留预占和审计前向修复'; END IF;
    END $$;
    DROP FUNCTION app.agent_run_limits(),app.agent_limits_save(uuid,integer,integer,integer,integer,integer,integer);
    DROP FUNCTION app.agent_limits_snapshot();
    DROP TABLE app.agent_limits;
ALTER TABLE app.agent_policy DROP CONSTRAINT agent_policy_max_steps_check,
    ADD CONSTRAINT agent_policy_max_steps_check CHECK(max_steps BETWEEN 1 AND 12);
ALTER TABLE app.agent_step_event DROP CONSTRAINT agent_step_event_step_no_check,
    ADD CONSTRAINT agent_step_event_step_no_check CHECK(step_no BETWEEN 1 AND 12);
ALTER TABLE app.agent_run DROP CONSTRAINT ck_agent_run_step,
    ADD CONSTRAINT ck_agent_run_step CHECK(step_no BETWEEN 1 AND 12);
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_step_no,
    ADD CONSTRAINT ck_chat_usage_step_no CHECK(step_no BETWEEN 1 AND 12),
    DROP CONSTRAINT ck_chat_usage_quality_step,
    ADD CONSTRAINT ck_chat_usage_quality_step CHECK(template_version NOT IN (30,34) OR step_no BETWEEN 1 AND 12),
    DROP CONSTRAINT ck_chat_usage_team_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 11
        WHEN template_version=26 THEN step_no BETWEEN 1 AND 12
        WHEN template_version=27 THEN step_no BETWEEN 2 AND 4
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 清单处理可用步骤 2 至 11，26 起草可用步骤 1 至 12，27 风险评估可用步骤 2 至 4。每次重试独立登记，保留历史终态。';
COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
    '30 终审与 34 动态规划仍按串行请求登记，可用步骤 1 至 12。';
COMMENT ON COLUMN app.agent_policy.max_steps IS '每轮最多模型请求步数，默认 8，范围 1 至 12。';
COMMENT ON COLUMN app.agent_run.step_no IS '当前模型请求序号，从 1 到 12。重启不重置。';
COMMENT ON COLUMN app.chat_usage.step_no IS '同一原消息内的模型请求序号，从 1 到 12。默认 1，不能为空。历史记录及单次优化使用第 1 步。';
COMMENT ON COLUMN app.agent_step_event.step_no IS '任务步骤序号。外发时对应本轮模型请求序号，纯本地任务从 1 开始。范围 1 至 12，无默认值，不能为空。';
COMMENT ON COLUMN app.agent_branch.step_no IS '原批次内的模型步骤号，1 至 12，和原用量登记一一对应。';
    DELETE FROM app.schema_migration WHERE version_no=27;
\endif
COMMIT;
