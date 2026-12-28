\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 14)<>14
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 15)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v15 到 v14 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=15) AS installed_policy \gset
\if :installed_policy
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_settings,app.agent_policy,app.agent_step_event,app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.agent_step_event)
           OR (SELECT count(*) FROM app.agent_policy)<>1
           OR NOT EXISTS(SELECT FROM app.agent_policy WHERE max_steps=8 AND budget_ms=90000 AND request_timeout_ms=45000
              AND max_tokens=4096 AND max_corrections=1 AND max_replans=2 AND read_retries=2 AND memory_enabled AND disabled_tools='{}')
           OR EXISTS(SELECT FROM app.chat_usage WHERE step_no>5)
           OR EXISTS(SELECT FROM app.agent_run WHERE step_no>5 OR budget_ms>50000 OR jsonb_array_length(progress)>24
              OR task_sources IS NOT NULL OR checkpoint IS NOT NULL)
        THEN RAISE EXCEPTION '已有新策略、步骤事件、未决断点或扩展数据，请保留 v15 并向前修复'; END IF;
    END $$;
    DROP FUNCTION app.agent_runtime_policy(),app.agent_overview(),
        app.agent_policy_save(uuid,integer,integer,integer,integer,integer,integer,integer,integer,integer,boolean,smallint[]),
        app.agent_policy_snapshot();
    DROP TABLE app.agent_step_event,app.agent_policy;
    CREATE OR REPLACE FUNCTION app.invalidate_agent_runs() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
    BEGIN
        UPDATE app.agent_run SET stage_code=80,checkpoint=NULL,execution_id=NULL,lease_until=NULL,
            changed_at=clock_timestamp()
          WHERE employee_id=CASE WHEN TG_OP='DELETE' THEN OLD.employee_id ELSE NEW.employee_id END
            AND stage_code IN (10,20,30);
        RETURN NULL;
    END $$;
    ALTER TABLE app.agent_run
        DROP COLUMN task_sources, DROP CONSTRAINT ck_agent_run_step, DROP CONSTRAINT ck_agent_run_budget,
        DROP CONSTRAINT ck_agent_run_progress,
        ADD CONSTRAINT ck_agent_run_step CHECK(step_no BETWEEN 1 AND 5),
        ADD CONSTRAINT ck_agent_run_budget CHECK(budget_ms BETWEEN 0 AND 50000),
        ADD CONSTRAINT ck_agent_run_progress CHECK(jsonb_typeof(progress)='array' AND jsonb_array_length(progress)<=24);
    COMMENT ON COLUMN app.agent_run.step_no IS '当前模型请求序号，从 1 到 5。重启不重置。';
    COMMENT ON COLUMN app.agent_run.budget_ms IS '剩余执行预算，毫秒，初始 50000。停机不扣减。';
    ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_step_no,
        ADD CONSTRAINT ck_chat_usage_step_no CHECK(step_no BETWEEN 1 AND 5);
    COMMENT ON COLUMN app.chat_usage.step_no IS '同一原消息内的模型请求序号，从 1 到 5。默认 1，不能为空。历史记录及单次优化使用第 1 步。';
    DELETE FROM app.schema_migration WHERE version_no=15;
\endif
COMMIT;
