\set ON_ERROR_STOP on
-- 仅撤回受限函数，不删除或改写任何状态、原单、名额和审计记录。先停止依赖此入口的后台。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no IN (1,2,3,4))<>4
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3,4,5))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v5 到 v4 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=5) AS installed_failure \gset
\if :installed_failure
    SET LOCAL ROLE pilot_owner;
    DROP FUNCTION app.fail_disabled_image(uuid,uuid,integer);
    DELETE FROM app.schema_migration WHERE version_no=5;
    RESET ROLE;
\endif
COMMIT;
