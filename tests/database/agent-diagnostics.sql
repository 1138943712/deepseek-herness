\set ON_ERROR_STOP on
-- 两个本人在相同原消息号下登记诊断。仅在空白临时库的重装测试内执行。
BEGIN;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat('a',64),repeat('0',64) FROM app.employee_binding;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE uid text; BEGIN
    FOREACH uid IN ARRAY ARRAY['101','102'] LOOP
        PERFORM set_config('app.employee_id',uid,true);
        IF EXISTS(SELECT FROM app.chat_usage) THEN RAISE EXCEPTION '读取到另一员工的决策记录'; END IF;
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code)
            SELECT repeat('a',64),1,kind FROM generate_series(170,250,10) kind;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (uid::bigint,repeat('a',64),'deepseek-flash',29,10,1);
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (uid::bigint,repeat('a',64),'deepseek-flash',28,10,3) ON CONFLICT DO NOTHING;
        IF FOUND THEN RAISE EXCEPTION '决策模板允许同时登记另一串行步骤'; END IF;
        BEGIN
            INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                VALUES (uid::bigint,repeat('a',64),'deepseek-flash',27,10,2);
            RAISE EXCEPTION '决策未结算即允许开始评估';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.chat_usage SET status_code=20,input_tokens=8,output_tokens=1
            WHERE employee_id=uid::bigint AND event_key=repeat('a',64) AND step_no=1;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (uid::bigint,repeat('a',64),'deepseek-flash',27,10,2);
        BEGIN
            PERFORM 1 FROM app.agent_step_event;
            RAISE EXCEPTION '员工能读取原始诊断表';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('a',64),1,171);
            RAISE EXCEPTION '未知事件码可写入';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('a',64),1,NULL);
            RAISE EXCEPTION '事件码可空';
        EXCEPTION WHEN not_null_violation THEN NULL; END;
    END LOOP;
    BEGIN
        INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES(101,repeat('a',64),1,250);
        RAISE EXCEPTION '允许替他人写入';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM set_config('app.employee_id','',true);
    BEGIN
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('a',64),1,240);
        RAISE EXCEPTION '允许无身份写入';
    EXCEPTION WHEN insufficient_privilege OR not_null_violation THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE report jsonb:=app.agent_overview(); expected integer; BEGIN
    IF report::text ~ 'employee|session|event_key|marker|sources|aaaaaaaa'
       OR jsonb_array_length(report->0->'events')<>9
    THEN RAISE EXCEPTION '诊断聚合数量或脱敏错误'; END IF;
    FOR expected IN 170..250 BY 10 LOOP
        IF NOT (report->0->'events' @> jsonb_build_array(jsonb_build_object(
            'kind',expected,'tool',NULL,'count',2,'avgMs',NULL)))
        THEN RAISE EXCEPTION '未正确归并事件 %',expected; END IF;
    END LOOP;
    BEGIN
        PERFORM 1 FROM app.agent_step_event;
        RAISE EXCEPTION '管理员能读取原始诊断表';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
\echo 'PASS v17 九类事件编码、匿名聚合、同号员工隔离和决策请求串行登记'
