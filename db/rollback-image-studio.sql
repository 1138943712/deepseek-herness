\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 10)<>10
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 11)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v11 到 v10 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=11) AS installed_studio \gset
\if :installed_studio
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.employee_binding,app.image_task,app.image_reference,app.image_quality IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.image_reference) OR EXISTS (SELECT 1 FROM app.image_quality)
           OR EXISTS (SELECT 1 FROM app.image_task WHERE aspect_ratio_code<>10 OR archive_recovery_count<>0)
        THEN RAISE EXCEPTION '已有多图、非默认比例、归档恢复或质检数据，保留 v11'; END IF;
    END $$;
    DROP TRIGGER employee_binding_cancel_quality ON app.employee_binding;
    DROP TRIGGER image_task_cancel_quality ON app.image_task;
    DROP TRIGGER image_options_guard ON app.image_task;
    DROP TABLE app.image_reference,app.image_quality;
    DROP FUNCTION app.cancel_image_quality(),app.guard_image_options(),app.guard_image_quality(),app.guard_image_registration();
    ALTER TABLE app.image_task DROP COLUMN aspect_ratio_code, DROP COLUMN archive_recovery_count;
    DELETE FROM app.schema_migration WHERE version_no=11;
    RESET ROLE;
\endif
COMMIT;
