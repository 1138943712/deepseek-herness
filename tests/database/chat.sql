\set ON_ERROR_STOP on
-- 仅供独立测试库，写入全部回滚。两位员工同号，另有 B 独立收据供复合外键拒绝检查。
BEGIN;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
VALUES (101,repeat('a',64),repeat('1',64)),(102,repeat('a',64),repeat('2',64)),
       (102,repeat('b',64),repeat('2',64));
DO $$ BEGIN
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('a',64),'deepseek-flash',1,99);
        RAISE EXCEPTION '未拒绝未知状态';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('a',64),'deepseek-flash',1,NULL);
        RAISE EXCEPTION '未拒绝空状态';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
END $$;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
DO $$ DECLARE
    invalid_step integer;
BEGIN
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('b',64),'deepseek-flash',1,10);
        RAISE EXCEPTION 'A 绑定了 B 的收据';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (102,repeat('b',64),'deepseek-flash',1,10);
        RAISE EXCEPTION 'A 能替 B 登记';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('a',64),'deepseek-flash',1,20);
        RAISE EXCEPTION '允许直接登记完成';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('a',64),'deepseek-flash',1,10) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'A 未能登记'; END IF;
    IF NOT EXISTS (SELECT 1 FROM app.chat_usage WHERE step_no=1) THEN RAISE EXCEPTION '旧调用未默认登记第一步'; END IF;
    BEGIN
        UPDATE app.chat_usage SET step_no=2,status_code=20;
        RAISE EXCEPTION '允许修改步骤';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (101,repeat('a',64),'deepseek-flash',1,10,2) ON CONFLICT DO NOTHING;
    IF FOUND THEN RAISE EXCEPTION '同一事件允许多条待核实登记'; END IF;
    BEGIN
        UPDATE app.chat_usage SET employee_id=102;
        RAISE EXCEPTION '允许修改归属';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        UPDATE app.chat_usage SET status_code=20,input_tokens=-1;
        RAISE EXCEPTION '允许负数用量';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE app.chat_usage SET status_code=20,input_tokens=15,output_tokens=0
        WHERE employee_id=101 AND event_key=repeat('a',64) AND status_code=10;
    IF NOT FOUND THEN RAISE EXCEPTION 'A 未能结算'; END IF;
    UPDATE app.chat_usage SET status_code=30;
    IF FOUND THEN RAISE EXCEPTION '允许修改终态'; END IF;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (101,repeat('a',64),'deepseek-flash',1,10) ON CONFLICT DO NOTHING;
    IF FOUND THEN RAISE EXCEPTION '同一事件可再次登记第一步'; END IF;
    FOR step IN 2..12 LOOP
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (101,repeat('a',64),'deepseek-flash',1,10,step);
        UPDATE app.chat_usage SET status_code=20,input_tokens=step,output_tokens=1
            WHERE employee_id=101 AND event_key=repeat('a',64) AND step_no=step AND status_code=10;
        IF NOT FOUND THEN RAISE EXCEPTION '没有结算第 % 步',step; END IF;
    END LOOP;
    FOREACH invalid_step IN ARRAY ARRAY[0,13] LOOP
        BEGIN
            INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                VALUES (101,repeat('a',64),'deepseek-flash',1,10,invalid_step);
            RAISE EXCEPTION '允许越界步骤 %',invalid_step;
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (101,repeat('a',64),'deepseek-flash',1,10,NULL);
        RAISE EXCEPTION '允许空步骤';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
END $$;
SELECT set_config('app.employee_id','102',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.chat_usage) THEN RAISE EXCEPTION 'B 能看见 A 的用量'; END IF;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
        VALUES (102,repeat('a',64),'deepseek-flash',1,10);
    UPDATE app.chat_usage SET status_code=30 WHERE status_code=10;
    IF NOT FOUND OR (SELECT count(*) FROM app.chat_usage)<>1 OR NOT EXISTS (
        SELECT 1 FROM app.chat_usage WHERE employee_id=102 AND status_code=30
        AND input_tokens IS NULL AND output_tokens IS NULL AND cost IS NULL)
    THEN RAISE EXCEPTION 'B 的未知用量或费用处理错误'; END IF;
END $$;
SELECT set_config('app.employee_id','101',true);
DO $$ BEGIN
    IF (SELECT count(*) FROM app.chat_usage WHERE status_code=20)<>12
        OR (SELECT sum(input_tokens) FROM app.chat_usage) IS DISTINCT FROM 92 OR NOT EXISTS (
        SELECT 1 FROM app.chat_usage WHERE employee_id=101 AND step_no=1 AND status_code=20
        AND input_tokens=15 AND output_tokens=0 AND cost IS NULL)
    THEN RAISE EXCEPTION 'A 的同号用量异常'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.chat_usage) THEN RAISE EXCEPTION '停用的 A 还能读取账本'; END IF;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS (SELECT 1 FROM app.chat_usage) THEN RAISE EXCEPTION '无身份能读取账本'; END IF;
END $$;
ROLLBACK;
\echo 'PASS 聊天用量同号隔离、跨员工关联拒绝、十二步分别结算、步号范围、单笔待核实、空值与停用'
