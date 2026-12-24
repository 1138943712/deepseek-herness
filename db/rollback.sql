\set ON_ERROR_STOP on
-- 仅允许撤回尚无业务数据的首次安装。已产生素材或审计记录时保留数据，使用兼容版本修复。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(746218, 1);
SELECT to_regclass('app.schema_migration') IS NOT NULL AS installed \gset
\if :installed
    LOCK TABLE app.employee_binding, app.asset, app.asset_check, app.audit_event IN ACCESS EXCLUSIVE MODE;
    DO $$
    BEGIN
        IF current_database() <> 'pilot'
           OR (SELECT count(*) FROM app.schema_migration) <> 1
           OR NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no = 1)
           OR EXISTS (SELECT 1 FROM app.asset)
           OR EXISTS (SELECT 1 FROM app.audit_event)
           OR EXISTS (SELECT 1 FROM app.asset_check)
           OR (SELECT count(*) FROM app.employee_binding WHERE (employee_id,slot_code) IN ((101,10),(102,20))
               AND auth_version = 1 AND status_code = 10) <> 2
        THEN RAISE EXCEPTION '已有数据、授权或迁移版本发生变化，不能撤回初次安装';
        END IF;
    END $$;
    -- 不使用 CASCADE，任何未知的下游依赖都会中断并回滚本次操作。
    DROP TABLE app.asset_check, app.asset, app.audit_event, app.employee_binding, app.schema_migration;
    DROP FUNCTION app.check_next(integer, uuid), app.schedule_check(), app.change_binding(),
                  app.audit(uuid, integer, integer, text, integer), app.binding_active(integer), app.employee_id();
    DROP SCHEMA app;
    DROP ROLE pilot_app, pilot_worker, pilot_owner;
    GRANT TEMPORARY ON DATABASE pilot TO PUBLIC;
\endif
COMMIT;
