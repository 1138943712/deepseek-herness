-- 仅在 reinstall.sql 创建的隔离集群中验证，同一键跨员工独立。
BEGIN;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat(c,64),repeat('0',64) FROM app.employee_binding CROSS JOIN unnest(ARRAY['d','4','5','6','7']) c;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE uid bigint; n integer;
BEGIN
    FOREACH uid IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',uid::text,true);
        IF EXISTS(SELECT FROM app.image_task) OR EXISTS(SELECT FROM app.chat_usage)
        THEN RAISE EXCEPTION 'Send 分支跨员工可见'; END IF;
        FOREACH n IN ARRAY ARRAY[0,1,2,3,4,5,6,1] LOOP
            BEGIN
                INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,output_no,
                    fingerprint,model_id,execution_mode_code,input_type_code,request_text,stage_code)
                VALUES(uid,gen_random_uuid(),1,repeat('a',64),repeat('b',64),n,
                    repeat('c',64),'gpt-image-2.6',10,10,'测试图片',10);
                IF n NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION '接受非法序号'; END IF;
            EXCEPTION
                WHEN check_violation THEN IF n BETWEEN 1 AND 5 THEN RAISE; END IF;
                WHEN unique_violation THEN IF n<>1 THEN RAISE; END IF;
            END;
        END LOOP;
        IF (SELECT count(*) FROM app.image_task)<>5 THEN RAISE EXCEPTION '图片去重失败'; END IF;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            SELECT uid,repeat('d',64),'deepseek-flash',26,10,i FROM generate_series(1,5) i;
        UPDATE app.chat_usage SET status_code=20,input_tokens=5,output_tokens=1 WHERE employee_id=uid;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            SELECT uid,repeat(i::text,64),'deepseek-flash',30,10,i FROM generate_series(4,7) i;
    END LOOP;
END $$;
ROLLBACK;
\echo 'PASS Send 双账号出图边界、重复键和并行协作登记'
