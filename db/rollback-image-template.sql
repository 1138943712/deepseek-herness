\set ON_ERROR_STOP on
-- 停止新任务并切换到旧版调用方后执行。保留已登记的模板版本及原始尝试。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no IN (1,2,3,4,5,6,7))<>7
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3,4,5,6,7,8))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v8 到 v7 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=8) AS installed_template \gset
\if :installed_template
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.image_attempt IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.image_attempt WHERE template_version<>1)
        THEN RAISE EXCEPTION '已有通用生图记录，请保留 v8 并向前修复'; END IF;
    END $$;
    DROP FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer);
    ALTER TABLE app.image_attempt DROP CONSTRAINT ck_image_attempt_template_version;
    COMMENT ON COLUMN app.image_attempt.template_version IS '原始构造模板版本，默认 1。';
    DELETE FROM app.schema_migration WHERE version_no=8;
    RESET ROLE;
\endif
COMMIT;
