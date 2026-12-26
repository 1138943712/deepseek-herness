\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 9)<>9
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 10)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v10 到 v9 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=10) AS installed_steps \gset
\if :installed_steps
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.chat_usage IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.chat_usage WHERE step_no IS DISTINCT FROM 1)
        THEN RAISE EXCEPTION '已有多步对话用量，保留 v10'; END IF;
    END $$;
    DROP INDEX app.ux_chat_usage_pending;
    ALTER TABLE app.chat_usage
        DROP CONSTRAINT pk_chat_usage,
        DROP COLUMN step_no,
        ADD CONSTRAINT pk_chat_usage PRIMARY KEY (employee_id,event_key);
    COMMENT ON TABLE app.chat_usage IS '每名员工的每个普通对话事件最多一笔真实模型尝试，与记忆整理及生图独立计量。';
    DELETE FROM app.schema_migration WHERE version_no=10;
    RESET ROLE;
\endif
COMMIT;
