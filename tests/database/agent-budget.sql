\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
    IF current_setting('pilot.connector_test',true) IS DISTINCT FROM 'new-cluster'
        OR EXISTS(SELECT FROM app.agent_budget) OR (SELECT config_version FROM app.agent_settings)<>1
    THEN RAISE EXCEPTION '仅可在全新隔离库运行'; END IF;
END $$;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat(i::text,64),repeat('f',64) FROM app.employee_binding CROSS JOIN generate_series(1,2) i;
INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,
    stage_code,step_no,budget_ms,recover_until,config_version,checkpoint)
    SELECT employee_id,repeat(i::text,64),gen_random_uuid(),auth_version,repeat('2',64),repeat('3',64),
        30,1,0,clock_timestamp()+interval '1 hour',1,'x' FROM app.employee_binding CROSS JOIN generate_series(1,2) i;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE token uuid:=gen_random_uuid(); BEGIN
    IF app.agent_budget_snapshot() IS DISTINCT FROM
        '{"configVersion":1,"taskCny":null,"dayCny":null,"parallelLimit":5}'::jsonb
    THEN RAISE EXCEPTION '金额默认值不匹配'; END IF;
    IF app.agent_budget_save(token,1,0.35,0.35,1) IS DISTINCT FROM
        '{"configVersion":2,"taskCny":"0.3500","dayCny":"0.3500","parallelLimit":1}'::jsonb
       OR app.agent_budget_save(gen_random_uuid(),1,NULL,NULL,4) IS NOT NULL
    THEN RAISE EXCEPTION '版本控制异常'; END IF;
    BEGIN
        PERFORM app.agent_budget_save(token,2,0,0,3);
        RAISE EXCEPTION '审计冲突未回滚';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_budget_save(gen_random_uuid(),2,0.01,0.01,6);
        RAISE EXCEPTION '允许非法并发';
    EXCEPTION WHEN check_violation THEN NULL; END;
    PERFORM app.agent_setting_save(gen_random_uuid(),36,2);
    IF app.agent_budget_snapshot()->>'taskCny' IS DISTINCT FROM '0.3500' THEN RAISE EXCEPTION '配置被覆盖'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE uid bigint; i integer; BEGIN
    FOREACH uid IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',uid::text,true);
        IF app.agent_parallel_limit() IS DISTINCT FROM 1 THEN RAISE EXCEPTION '并发策略未读取'; END IF;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES(uid,repeat('1',64),'deepseek-flash',26,10,1);
        FOR i IN 1..2 LOOP
            BEGIN
                INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                    VALUES(uid,repeat(i::text,64),'deepseek-flash',26,10,2);
                RAISE EXCEPTION '超过预占上限';
            EXCEPTION WHEN SQLSTATE 'P7B01' THEN NULL; END;
        END LOOP;
    END LOOP;
END $$;
RESET ROLE;
UPDATE app.chat_usage SET cost=0,status_code=20 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('1',64),'deepseek-flash',26,10,2);
SET LOCAL ROLE pilot_agent_admin;
SELECT app.agent_budget_save(gen_random_uuid(),3,0.35,NULL,2);
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES(101,repeat('1',64),'deepseek-flash',26,10,3);
        RAISE EXCEPTION '单任务上限失效';
    EXCEPTION WHEN SQLSTATE 'P7B01' THEN NULL; END;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES(101,repeat('2',64),'deepseek-flash',26,10,3);
END $$;
SET LOCAL ROLE pilot_agent_admin;
SELECT app.agent_budget_save(gen_random_uuid(),4,0,NULL,2);
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='102';
DO $$ BEGIN
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES(102,repeat('2',64),'deepseek-flash',26,10,3);
        RAISE EXCEPTION '零预算失效';
    EXCEPTION WHEN SQLSTATE 'P7B01' THEN NULL; END;
END $$;
ROLLBACK;
