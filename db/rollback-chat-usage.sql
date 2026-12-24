\set ON_ERROR_STOP on
-- 先停止对话外发并确认备份。任何已登记记录都必须保留，不能删除后再发。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no IN (1,2,3,4,5))<>5
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3,4,5,6))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v6 到 v5 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=6) AS installed_chat \gset
\if :installed_chat
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.chat_usage IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.chat_usage)
        THEN RAISE EXCEPTION '已有对话尝试或用量，保留记录并向前修复'; END IF;
    END $$;
    DROP TABLE app.chat_usage;
    DELETE FROM app.schema_migration WHERE version_no=6;
    RESET ROLE;
\endif
COMMIT;
