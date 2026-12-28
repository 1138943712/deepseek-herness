\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 19)<>19
       OR EXISTS (SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 20)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v20 到 v19 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=20) AS installed_delivery \gset
\if :installed_delivery
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_run,app.chat_usage,app.agent_step_event IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
        IF EXISTS(SELECT FROM app.agent_step_event WHERE delivery_reason_code IS NOT NULL)
        THEN RAISE EXCEPTION '已写入未交付原因，请保留 v20 和兼容读端'; END IF;
    END $$;
    DROP FUNCTION app.agent_delivery_summary();
    DROP INDEX app.idx_agent_step_turn;
    ALTER TABLE app.agent_step_event DROP COLUMN delivery_reason_code;
    DELETE FROM app.schema_migration WHERE version_no=20;
\endif
COMMIT;
