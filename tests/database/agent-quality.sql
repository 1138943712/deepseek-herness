\set ON_ERROR_STOP on
-- 在重装测试的空白临时库内使用同号消息，事务结束即回滚。
BEGIN;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat('a',64),repeat('0',64) FROM app.employee_binding;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE uid bigint; other_uid bigint; bad_step integer; BEGIN
    FOR uid,other_uid IN VALUES (101,102),(102,101) LOOP
        PERFORM set_config('app.employee_id',uid::text,true);
        IF EXISTS(SELECT FROM app.chat_usage) THEN RAISE EXCEPTION '读取到另一员工的校验用量'; END IF;
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code)
            SELECT repeat('a',64),2,kind FROM generate_series(260,290,10) kind;
        BEGIN
            INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code)
                VALUES (other_uid,repeat('a',64),2,270);
            RAISE EXCEPTION '允许代另一员工写入校验事件';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                VALUES (other_uid,repeat('a',64),'deepseek-flash',30,10,2);
            RAISE EXCEPTION '允许代另一员工登记校验请求';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        FOR bad_step IN 1..12 LOOP
            CONTINUE WHEN bad_step IN (2,4,5,6,7);
            BEGIN
                INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                    VALUES (uid,repeat('a',64),'deepseek-flash',30,10,bad_step);
                RAISE EXCEPTION '校验请求的非法步号 % 可登记',bad_step;
            EXCEPTION WHEN check_violation THEN NULL; END;
        END LOOP;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (uid,repeat('a',64),'deepseek-flash',30,10,2);
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (uid,repeat('a',64),'deepseek-flash',30,10,4) ON CONFLICT DO NOTHING;
        IF FOUND THEN RAISE EXCEPTION '允许同时登记两个答案校验请求'; END IF;
        BEGIN
            INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                VALUES (uid,repeat('a',64),'deepseek-flash',26,10,1);
            RAISE EXCEPTION '校验未结算即允许混登并行批次';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.chat_usage SET status_code=20,input_tokens=8,output_tokens=1
            WHERE employee_id=uid AND event_key=repeat('a',64) AND step_no=2;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (uid,repeat('a',64),'deepseek-flash',30,10,4);
        IF (SELECT count(*) FROM app.chat_usage)<>2 THEN RAISE EXCEPTION '校验请求笔数异常'; END IF;
        BEGIN
            PERFORM 1 FROM app.agent_step_event;
            RAISE EXCEPTION '员工可读取原始校验记录';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS(SELECT FROM app.chat_usage) THEN RAISE EXCEPTION '无身份可查校验用量'; END IF;
    BEGIN
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('a',64),2,290);
        RAISE EXCEPTION '无身份可登记校验事件';
    EXCEPTION WHEN insufficient_privilege OR not_null_violation THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE report jsonb:=app.agent_overview(); expected integer; BEGIN
    IF report::text ~ 'employee|session|event_key|marker|sources|aaaaaaaa'
       OR jsonb_array_length(report->0->'events')<>4
    THEN RAISE EXCEPTION '校验事件聚合数量或脱敏错误'; END IF;
    FOR expected IN 260..290 BY 10 LOOP
        IF NOT (report->0->'events' @> jsonb_build_array(jsonb_build_object(
            'kind',expected,'tool',NULL,'count',2,'avgMs',NULL)))
        THEN RAISE EXCEPTION '未正确归并校验事件 %',expected; END IF;
    END LOOP;
END $$;
ROLLBACK;
\echo 'PASS v18 四类约束和校验事件、匿名聚合、同号员工隔离、串行登记和校验步号'
