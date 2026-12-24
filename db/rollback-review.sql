\set ON_ERROR_STOP on
-- 仅允许撤回没有任务、去重收据和用量的 v3。停止整理服务后执行，保留 v1、v2 的表和数据。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database() <> 'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no IN (1,2)) <> 2
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v3 到 v2 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=3) AS installed_review \gset
\if :installed_review
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.employee_binding, app.memory_review, app.memory_usage IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.memory_review) OR EXISTS (SELECT 1 FROM app.memory_usage)
        THEN RAISE EXCEPTION '已有整理任务或用量，不得回退，请保留数据并向前修复'; END IF;
    END $$;
    DROP TRIGGER employee_binding_cancel_reviews ON app.employee_binding;
    DROP TABLE app.memory_usage, app.memory_review;
    DROP FUNCTION app.guard_memory_review(), app.valid_review_candidates(jsonb), app.cancel_memory_reviews();
    DELETE FROM app.schema_migration WHERE version_no=3;
    RESET ROLE;
\endif
COMMIT;
