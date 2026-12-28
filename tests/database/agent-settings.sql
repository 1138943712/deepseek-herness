\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE token uuid:=gen_random_uuid(); saved record; BEGIN
    IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace='app'::regnamespace AND relkind='r'
               AND has_any_column_privilege(current_user,oid,'SELECT,UPDATE,INSERT'))
       OR has_function_privilege(current_user,'app.employee_id()','EXECUTE')
       OR NOT EXISTS (SELECT 1 FROM app.agent_setting_snapshot() WHERE recovery_hours=24 AND config_version=1)
    THEN RAISE EXCEPTION '管理角色有表权限或初始配置不正确'; END IF;
    PERFORM app.agent_admin_event(gen_random_uuid(),10,10,NULL);
    SELECT * INTO STRICT saved FROM app.agent_setting_save(token,48,1);
    IF saved.recovery_hours<>48 OR saved.config_version<>2
       OR EXISTS (SELECT 1 FROM app.agent_setting_save(gen_random_uuid(),18,1))
    THEN RAISE EXCEPTION '修改或旧版本冲突处理异常'; END IF;
    BEGIN
        PERFORM app.agent_setting_save(token,12,2);
        RAISE EXCEPTION '重复审计编号仍成功修改';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_setting_save(gen_random_uuid(),169,2);
        RAISE EXCEPTION '超长时限通过';
    EXCEPTION WHEN check_violation THEN NULL; END;
    IF NOT EXISTS (SELECT 1 FROM app.agent_setting_snapshot() WHERE recovery_hours=48 AND config_version=2)
    THEN RAISE EXCEPTION '失败操作没有回滚'; END IF;
    PERFORM app.agent_admin_event(gen_random_uuid(),20,10,NULL);
END $$;
RESET ROLE;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.agent_admin_audit WHERE principal='admin' AND audit_action_code=90
            AND prior_hours=24 AND recovery_hours=48 AND config_version=2 AND audit_outcome_code=10)
       OR NOT EXISTS (SELECT 1 FROM app.agent_admin_audit WHERE audit_action_code=90
            AND audit_outcome_code=20 AND reason_code=40902)
    THEN RAISE EXCEPTION '缺少变更记录或拒绝记录'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE employee text; BEGIN
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS (SELECT 1 FROM app.agent_settings) THEN RAISE EXCEPTION '无身份可以查任务配置'; END IF;
    FOREACH employee IN ARRAY ARRAY['101','102'] LOOP
        PERFORM set_config('app.employee_id',employee,true);
        IF NOT EXISTS (SELECT 1 FROM app.agent_settings WHERE singleton=1 AND recovery_hours=48 AND config_version=2)
        THEN RAISE EXCEPTION '工作区未读取统一时长'; END IF;
        BEGIN
            PERFORM app.agent_setting_save(gen_random_uuid(),24,2);
            RAISE EXCEPTION '业务角色可以执行策略变更';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.agent_settings SET recovery_hours=5;
            RAISE EXCEPTION '业务角色可以直接修改配置';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
END $$;
ROLLBACK;
\echo 'PASS v13 独立管理权限、变更审计、全局恢复时长、冲突、审计失败回滚和员工拒绝'
