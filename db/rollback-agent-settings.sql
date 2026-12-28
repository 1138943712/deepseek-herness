\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 12)<>12
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 13)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v13 到 v12 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=13) AS installed_settings \gset
\if :installed_settings
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_settings,app.agent_admin_audit IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.agent_admin_audit)
           OR NOT EXISTS (SELECT 1 FROM app.agent_settings WHERE config_version=1 AND recovery_hours=24)
        THEN RAISE EXCEPTION '已有管理操作或非默认配置，保留 v13 并向前修复'; END IF;
    END $$;
    REVOKE USAGE ON SCHEMA app FROM pilot_agent_admin;
    DROP FUNCTION app.agent_setting_save(uuid,integer,integer),app.agent_setting_snapshot(),
                  app.agent_admin_event(uuid,integer,integer,integer);
    DROP TABLE app.agent_admin_audit,app.agent_settings;
    DELETE FROM app.schema_migration WHERE version_no=13;
    RESET ROLE;
    DROP ROLE pilot_agent_admin;
\endif
COMMIT;
