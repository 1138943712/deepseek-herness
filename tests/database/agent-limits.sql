\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
    IF current_setting('pilot.connector_test',true) IS DISTINCT FROM 'new-cluster'
        OR EXISTS(SELECT FROM app.agent_limits) OR (SELECT config_version FROM app.agent_settings)<>1
    THEN RAISE EXCEPTION '仅限全新隔离库'; END IF;
END $$;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE id uuid:=gen_random_uuid(); BEGIN
    IF app.agent_limits_snapshot() IS DISTINCT FROM '{"configVersion":1,"chat":3,"lookup":6,"analysis":12,"team":20,"project":32}'::jsonb
    THEN RAISE EXCEPTION '默认值错误'; END IF;
    IF app.agent_limits_save(id,1,1,5,15,18,31)->>'project' IS DISTINCT FROM '31' OR
       app.agent_limits_save(gen_random_uuid(),1,1,1,1,1,1) IS NOT NULL
    THEN RAISE EXCEPTION '版本校验错误'; END IF;
    BEGIN
        PERFORM app.agent_limits_save(id,2,1,1,1,1,1);
        RAISE EXCEPTION '审计冲突被忽略';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_limits_save(gen_random_uuid(),2,0,33,20,15,30);
        RAISE EXCEPTION '错误配置通过';
    EXCEPTION WHEN check_violation THEN NULL; END;
    PERFORM app.agent_policy_save(gen_random_uuid(),24,2,32,90000,45000,4096,1,2,2,true,ARRAY[]::smallint[]);
END $$;
RESET ROLE;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat('1',64),repeat('f',64) FROM app.employee_binding;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO $$ DECLARE s integer; BEGIN
    IF app.agent_run_limits() IS DISTINCT FROM '{"configVersion":3,"chat":1,"lookup":5,"analysis":15,"team":18,"project":31}'::jsonb
    THEN RAISE EXCEPTION '生效版本不符'; END IF;
    FOR s IN 1..32 LOOP
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES(101,repeat('1',64),'deepseek-flash',CASE WHEN s=32 THEN 30 ELSE 26 END,10,s);
        UPDATE app.chat_usage SET status_code=20 WHERE employee_id=101 AND step_no=s;
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('1',64),s,160);
    END LOOP;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES(101,repeat('1',64),'deepseek-flash',26,10,33);
        RAISE EXCEPTION '第33步未拦截';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
ROLLBACK;
