\set ON_ERROR_STOP on
-- 仅在没有生图任务且额度配置未调整时回退 v4，保留 v3 及之前的数据。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(746218, 1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int / 10000 <> 18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no IN (1,2,3))<>3
       OR EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3,4))
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v4 到 v3 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=4) AS installed_image \gset
\if :installed_image
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.employee_binding,app.asset,app.image_task,app.image_attempt,app.image_evidence,app.image_quota
        IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.image_attempt)
           OR EXISTS (SELECT 1 FROM app.image_evidence)
           OR (SELECT count(*) FROM app.image_quota)<>2 OR EXISTS (
               SELECT 1 FROM app.image_quota WHERE employee_id NOT IN (101,102) OR version_no<>1 OR paused_at IS NOT NULL
               OR day_count IS DISTINCT FROM 1 OR month_count IS DISTINCT FROM 1
               OR day_amount IS NOT NULL OR month_amount IS NOT NULL OR upper_cost IS NOT NULL)
        THEN RAISE EXCEPTION '已有生图任务、回执、费用或额度调整，禁止回退，请保留并向前修复'; END IF;
    END $$;
    DROP TRIGGER employee_binding_freeze_images ON app.employee_binding;
    DROP FUNCTION app.archive_disabled_image(uuid,uuid,bigint,uuid,text,integer,integer,integer),
        app.check_image_quota(),app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb),app.image_limit(app.image_quota,date);
    DROP TABLE app.image_evidence,app.image_attempt,app.image_quota,app.image_task;
    DROP FUNCTION app.guard_image_attempt(),app.freeze_image_tasks(),app.guard_image_task(),app.track_image_quota();

-- 还原 v3 的审计和素材触发器函数。
CREATE OR REPLACE FUNCTION app.audit(p_request uuid, p_action integer, p_outcome integer,
                          p_object text, p_reason integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject_id bigint := app.employee_id();
    -- 测试和运维可显式 SET ROLE，普通服务连接则按登录角色记账。
    actor name := COALESCE(NULLIF(current_setting('role'), 'none'), session_user::text);
BEGIN
    IF actor = 'pilot_app' AND p_action NOT IN (10, 20, 40, 50) THEN
        RAISE EXCEPTION '业务角色无权登记此动作' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.audit_event (request_id, employee_id, executor, audit_action_code,
                                 audit_outcome_code, object_id, reason_code, auth_version)
    VALUES (p_request, subject_id, actor, p_action, p_outcome, p_object, p_reason,
            (SELECT auth_version FROM app.employee_binding WHERE employee_id = subject_id));
END $$;
CREATE OR REPLACE FUNCTION app.schedule_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    version_now integer;
BEGIN
    -- 与停用更新互斥。停用在先则整个素材登记回滚，登记在先则停用时冻结。
    SELECT auth_version INTO version_now FROM app.employee_binding
    WHERE employee_id = NEW.employee_id AND status_code = 10 FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION '员工未启用' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.asset_check(employee_id, asset_id, auth_version)
    VALUES (NEW.employee_id, NEW.asset_id, version_now);
    RETURN NEW;
END $$;
    DELETE FROM app.schema_migration WHERE version_no=4;
    RESET ROLE;
\endif
COMMIT;
