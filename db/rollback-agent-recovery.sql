\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 13)<>13
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 14)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v14 到 v13 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=14) AS installed_runs \gset
\if :installed_runs
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.employee_binding,app.memory_version,app.agent_run IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT 1 FROM app.agent_run) THEN RAISE EXCEPTION '已有断点或交付记录，请保留数据并向前修复'; END IF;
    END $$;
    DROP TRIGGER agent_binding_changed ON app.employee_binding;
    DROP TRIGGER agent_memory_added ON app.memory_version;
    DROP TRIGGER agent_memory_removed ON app.memory_version;
    DROP TRIGGER agent_memory_changed ON app.memory_version;
    DROP FUNCTION app.invalidate_agent_runs();
    DROP TABLE app.agent_run;
    DELETE FROM app.schema_migration WHERE version_no=14;
\endif
COMMIT;
