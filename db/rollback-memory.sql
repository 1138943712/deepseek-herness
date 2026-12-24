\set ON_ERROR_STOP on
-- 仅撤回没有任何记忆记录的 v2，保留 v1 账号、素材、任务和审计。业务开启前先停用记忆入口和清理作业。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database() <> 'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=1)
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v2 到 v1 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=2) AS installed_memory \gset
\if :installed_memory
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.employee_binding, app.memory_event, app.memory_version, app.memory_evidence,
               app.memory_use, app.memory_withdrawal IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.memory_event) OR EXISTS (SELECT 1 FROM app.memory_version)
           OR EXISTS (SELECT 1 FROM app.memory_evidence) OR EXISTS (SELECT 1 FROM app.memory_use)
           OR EXISTS (SELECT 1 FROM app.memory_withdrawal)
        THEN RAISE EXCEPTION '存在记忆、收据或撤回记录，禁止回退，请保留数据并向前修复'; END IF;
    END $$;
    DROP TRIGGER employee_binding_retention ON app.employee_binding;
    ALTER TABLE app.employee_binding DROP COLUMN disabled_at;
    DROP TABLE app.memory_evidence, app.memory_use, app.memory_withdrawal, app.memory_event, app.memory_version;
    DROP FUNCTION app.check_memory_evidence(), app.withdraw_memory_evidence(),
        app.prune_employee_memory(bigint,timestamptz), app.prune_memory(), app.track_memory_retention();
    DELETE FROM app.schema_migration WHERE version_no=2;

-- 恢复已发布 v1 的审计动作权限，保留历史审计。
CREATE OR REPLACE FUNCTION app.audit(p_request uuid, p_action integer, p_outcome integer,
                          p_object text, p_reason integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject_id bigint := app.employee_id();
    -- 测试和运维可显式 SET ROLE，普通服务连接则按登录角色记账。
    actor name := COALESCE(NULLIF(current_setting('role'), 'none'), session_user::text);
BEGIN
    IF actor = 'pilot_app' AND p_action NOT IN (10, 20, 50) THEN
        RAISE EXCEPTION '业务角色无权登记此动作' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.audit_event (request_id, employee_id, executor, audit_action_code,
                                 audit_outcome_code, object_id, reason_code, auth_version)
    VALUES (p_request, subject_id, actor, p_action, p_outcome, p_object, p_reason,
            (SELECT auth_version FROM app.employee_binding WHERE employee_id = subject_id));
END $$;
    RESET ROLE;
\endif
COMMIT;
