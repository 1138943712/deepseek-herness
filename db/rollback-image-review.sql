\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 8)<>8
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 9)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v9 到 v8 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=9) AS installed_review \gset
\if :installed_review
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.image_task IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.image_task WHERE reviewed_at IS NOT NULL)
        THEN RAISE EXCEPTION '已有生图核对记录，保留 v9'; END IF;
    END $$;
    DROP TRIGGER image_review_reopen ON app.image_task;
    DROP FUNCTION app.reopen_image_review(),app.review_image_receipt(uuid,uuid,text);
    ALTER TABLE app.image_task DROP COLUMN reviewed_at;
    DELETE FROM app.schema_migration WHERE version_no=9;
    RESET ROLE;
\endif
COMMIT;
