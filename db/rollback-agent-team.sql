\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 15)<>15
       OR EXISTS (SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 16)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v16 到 v15 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=16) AS installed_team \gset
\if :installed_team
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '尚有待核实请求或未交付任务，请保留 v16 并核对原单'; END IF;
    END $$;
    DROP TRIGGER chat_batch_guard ON app.chat_usage;
    DROP FUNCTION app.guard_chat_batch();
    ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_team_step;
    COMMENT ON COLUMN app.chat_usage.template_version IS '外发时采用的对话模板版本号，正整数。';
    DROP INDEX app.ux_chat_usage_pending;
    CREATE UNIQUE INDEX ux_chat_usage_pending ON app.chat_usage(employee_id,event_key) WHERE status_code=10;
    COMMENT ON INDEX app.ux_chat_usage_pending IS '同一员工、原消息最多一笔待核实登记，上一笔结算后才可登记下一步。';
    DELETE FROM app.schema_migration WHERE version_no=16;
\endif
COMMIT;
