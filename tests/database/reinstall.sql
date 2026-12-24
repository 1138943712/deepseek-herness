\set ON_ERROR_STOP on
-- 只在全新的、独立的 PostgreSQL 18 测试集群运行，不能指向已安装的库或工作区。
DO $$ BEGIN
    IF current_database() <> 'pilot' OR to_regnamespace('app') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('pilot_owner','pilot_app','pilot_worker'))
       OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p'))
    THEN RAISE EXCEPTION '安装与回退演练需要空白、独立的 pilot 测试集群'; END IF;
END $$;
\ir ../../db/migrate.sql
SELECT set_config('test.first_install', 'app.asset'::regclass::oid::text, false);
\ir ../../db/migrate.sql
DO $$ BEGIN
    IF current_setting('test.first_install') <> 'app.asset'::regclass::oid::text
       OR (SELECT count(*) FROM app.employee_binding) <> 2
    THEN RAISE EXCEPTION '重入重建了表或重复登记员工'; END IF;
END $$;
\ir rls.sql
\ir ../../db/rollback.sql
\ir ../../db/rollback.sql
DO $$ BEGIN
    IF to_regnamespace('app') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('pilot_owner','pilot_app','pilot_worker'))
    THEN RAISE EXCEPTION '空库回退后仍有对象'; END IF;
END $$;
\ir ../../db/migrate.sql
\ir rls.sql
\echo 'PASS 安装、重入、回退、重复回退、重装和两轮隔离测试'
