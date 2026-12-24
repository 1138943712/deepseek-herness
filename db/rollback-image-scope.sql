\set ON_ERROR_STOP on
-- 必须先停止生图受理和作业。仅撤回尚未登记自助任务的结构，保留原名额、授权和额度。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no IN (1,2,3,4,5,6))<>6
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3,4,5,6,7))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v7 到 v6 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=7) AS installed_scope \gset
\if :installed_scope
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.image_task, app.image_attempt IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.image_task WHERE request_scope_code IS NOT NULL)
           OR EXISTS (SELECT 1 FROM app.image_attempt WHERE batch_id<>'b74e82d1-358d-48ec-918e-923b7e246a70')
        THEN RAISE EXCEPTION '存在自助任务或未知批次，保留原单并向前修复'; END IF;
    END $$;
    DROP FUNCTION app.check_self_image_quota(),app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb);
    ALTER FUNCTION app.reserve_image_v6(uuid,uuid,uuid,text,text,text,jsonb) RENAME TO reserve_image;
    GRANT EXECUTE ON FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb) TO pilot_app;
    DROP TRIGGER image_scope_guard ON app.image_task;
    DROP FUNCTION app.keep_image_scope();
    ALTER TABLE app.image_task DROP COLUMN request_scope_code;
    DROP INDEX app.ux_image_attempt_slot;
    CREATE UNIQUE INDEX ux_image_attempt_slot ON app.image_attempt(employee_id) WHERE batch_id IS NOT NULL;
    COMMENT ON INDEX app.ux_image_attempt_slot IS '仅试点使用，按员工全期一个名额，失败超时也不释放。';
    COMMENT ON COLUMN app.image_attempt.batch_id IS '本次真实验收批次 UUID，NULL 表示模拟。员工名额不随批次变化重置。';
    DELETE FROM app.schema_migration WHERE version_no=7;
    RESET ROLE;
\endif
COMMIT;
