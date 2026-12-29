\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 21)<>21
       OR EXISTS (SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 22)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v22 到 v21 回退'; END IF;
END $$;
SELECT EXISTS (SELECT FROM app.schema_migration WHERE version_no=22) AS installed_work \gset
\if :installed_work
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_run,app.chat_usage,app.agent_branch,app.agent_work,app.agent_lesson IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '存在待核实对话或未交付任务，请先核对原单'; END IF;
        IF EXISTS(SELECT FROM app.agent_branch) OR EXISTS(SELECT FROM app.agent_work)
           OR EXISTS(SELECT FROM app.agent_lesson) OR EXISTS(SELECT FROM app.chat_usage WHERE template_version=34
                OR (template_version=26 AND step_no>5) OR (template_version=30 AND step_no NOT IN (2,4,5,6,7)))
        THEN RAISE EXCEPTION '已有 v22 分支、方案、任务经验或新模板登记，请保留数据前向修复'; END IF;
    END $$;
    DROP FUNCTION app.work_steps(text);
    DROP TRIGGER run_data_clear ON app.agent_run;
    DROP TRIGGER work_removed ON app.agent_run;
    ALTER TABLE app.agent_run DROP COLUMN parent_work_id;
    DROP TABLE app.agent_lesson,app.agent_work,app.agent_branch;
    DROP FUNCTION app.clear_run_data(),app.clear_work_references(),app.guard_work_parent(),app.guard_lesson_edit(),app.expire_lesson_runs();
    DO $$ DECLARE body text;
    BEGIN
        SELECT prosrc INTO STRICT body FROM pg_proc
            WHERE oid='app.agent_delivery_summary()'::regprocedure AND proowner=current_user::regrole;
        IF regexp_count(body,'template_version=34')<>2 THEN RAISE EXCEPTION 'v22 交付统计模板口径不匹配'; END IF;
        EXECUTE format('CREATE OR REPLACE FUNCTION app.agent_delivery_summary() RETURNS jsonb
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS %L',
            replace(body,'(template_version BETWEEN 26 AND 30 OR template_version=34)','template_version BETWEEN 26 AND 30'));
    END $$;
    ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_team_step, DROP CONSTRAINT ck_chat_usage_quality_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 6
        WHEN template_version=26 THEN step_no BETWEEN 1 AND 5
        WHEN template_version=27 THEN step_no=2
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 只用步骤 2 至 6，26 起草可用步骤 1 至 5，27 只用步骤 2。历史终态保留。';
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step
    CHECK (template_version<>30 OR step_no IN (2,4,5,6,7));
COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
    '最终答案校验为串行请求，仅可登记在第 2 步或第 4 至 7 步。';
COMMENT ON COLUMN app.chat_usage.template_version IS '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策，30=最终答案校验。';
CREATE OR REPLACE FUNCTION app.prune_memory() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    binding record;
    total integer := 0;
BEGIN
    FOR binding IN SELECT employee_id,disabled_at FROM app.employee_binding ORDER BY employee_id FOR SHARE LOOP
        total := total + app.prune_employee_memory(binding.employee_id,binding.disabled_at);
    END LOOP;
    RETURN total;
END $$;
COMMENT ON FUNCTION app.prune_memory IS '按绑定逐员工清理停用满 7 天的记忆、30 天未确认的观察版本和过期摘录，返回直接处理的行数。';
    DELETE FROM app.schema_migration WHERE version_no=22;
\endif
COMMIT;
