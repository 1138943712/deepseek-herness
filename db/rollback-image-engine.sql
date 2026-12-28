\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 11)<>11
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 12)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v12 到 v11 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=12) AS installed_engine \gset
\if :installed_engine
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.employee_binding,app.image_task,app.image_attempt,app.image_reference IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.image_task WHERE engine_code IS DISTINCT FROM 10)
        THEN RAISE EXCEPTION '已有本地任务，禁止降级为可外发的任务，保留 v12'; END IF;
    END $$;
    DROP TRIGGER image_task_guard ON app.image_task;
    DROP TRIGGER image_progress_guard ON app.image_task;
    DROP TRIGGER image_local_guard ON app.image_task;
    DROP TRIGGER image_engine_guard ON app.image_task;
    DROP TRIGGER image_attempt_engine_guard ON app.image_attempt;
    DROP TRIGGER image_reference_engine_guard ON app.image_reference;
    DROP FUNCTION app.guard_image_engine(),app.finish_local_image();
    ALTER TABLE app.image_task DROP COLUMN engine_code;
    CREATE TRIGGER image_task_guard BEFORE INSERT OR UPDATE ON app.image_task
        FOR EACH ROW EXECUTE FUNCTION app.guard_image_task();
    DELETE FROM app.schema_migration WHERE version_no=12;
    RESET ROLE;
\endif
COMMIT;
