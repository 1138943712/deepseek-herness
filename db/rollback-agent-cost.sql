\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 18)<>18
       OR EXISTS (SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 19)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v19 到 v18 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=19) AS installed_cost \gset
\if :installed_cost
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
        IF EXISTS(SELECT FROM app.chat_usage WHERE cache_hit_tokens IS NOT NULL OR cache_miss_tokens IS NOT NULL
            OR price_version IS NOT NULL OR estimated_cost IS NOT NULL
            OR provider_request_id IS NOT NULL OR billing_request_id IS NOT NULL)
        THEN RAISE EXCEPTION '已写入新版计费明细或账单编号，请保留 v19 和兼容读端'; END IF;
    END $$;
    DROP FUNCTION app.reconcile_chat_cost(text,integer,integer,numeric);
    DROP FUNCTION app.agent_cost_summary();
    DROP INDEX app.idx_chat_usage_created,app.idx_chat_usage_provider;
    REVOKE SELECT (employee_id,event_key,model_id,template_version,status_code,input_tokens,output_tokens,cost,
        created_at,step_no,cache_hit_tokens,cache_miss_tokens,price_version,estimated_cost) ON app.chat_usage FROM pilot_app;
    ALTER TABLE app.chat_usage
        DROP COLUMN cache_hit_tokens, DROP COLUMN cache_miss_tokens, DROP COLUMN price_version,
        DROP COLUMN estimated_cost, DROP COLUMN provider_request_id, DROP COLUMN billing_request_id;
    GRANT SELECT ON app.chat_usage TO pilot_app;
    DELETE FROM app.schema_migration WHERE version_no=19;
\endif
COMMIT;
