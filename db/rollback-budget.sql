\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 25)<>25
       OR EXISTS(SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 26)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v26 到 v25 回退'; END IF;
END $$;
SELECT EXISTS(SELECT FROM app.schema_migration WHERE version_no=26) AS installed_budget \gset
\if :installed_budget
    SET LOCAL ROLE pilot_owner;
    \ir migrations/026-budget-check.sql
    LOCK TABLE app.agent_run,app.chat_usage,app.agent_budget IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
           OR EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_budget)
        THEN RAISE EXCEPTION '存在在途请求或策略变更，须保留预占和审计前向修复'; END IF;
    END $$;
    DROP TRIGGER agent_budget_guard ON app.chat_usage;
    DROP FUNCTION app.guard_agent_budget();
    DROP FUNCTION app.agent_parallel_limit();
    DROP FUNCTION app.agent_budget_save(uuid,integer,numeric,numeric,integer);
    DROP FUNCTION app.agent_budget_snapshot();
    DROP TABLE app.agent_budget;
    DELETE FROM app.schema_migration WHERE version_no=26;
\endif
COMMIT;
