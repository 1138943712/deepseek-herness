\set ON_ERROR_STOP on
-- 仅临时库执行，不接触服务商。两账号同号，不同协作分支及非法组合均回滚。
BEGIN;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat(c,64),repeat('0',64) FROM app.employee_binding CROSS JOIN unnest(ARRAY['a','b','c']) c;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO $$ DECLARE v integer; s integer; BEGIN
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        SELECT 101,repeat('a',64),'deepseek-flash',version,10,step
        FROM (VALUES(22,2),(22,3),(23,4),(23,5),(24,6)) AS job(version,step);
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (101,repeat('b',64),'deepseek-flash',26,10,1),(101,repeat('b',64),'deepseek-flash',27,10,2);
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (101,repeat('a',64),'deepseek-flash',22,10,2) ON CONFLICT DO NOTHING;
    IF FOUND OR (SELECT count(*) FROM app.chat_usage WHERE status_code=10)<>7
    THEN RAISE EXCEPTION '同一模型步骤重复登记或批次未完整登记'; END IF;

    FOR v,s IN VALUES (22,1),(23,1),(24,1),(22,12),(23,12),(24,12),(26,33),(27,1),(27,5) LOOP
        BEGIN
            INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                VALUES (101,repeat('c',64),'deepseek-flash',v,10,s);
            RAISE EXCEPTION '模板 % 接受非法步号 %',v,s;
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    -- 只有新登记可用放宽的步号。保留串行复核最后一步和原消息去重约束。
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        SELECT 101,repeat('a',64),'deepseek-flash',version,10,step
        FROM (VALUES(22,7),(23,8),(24,9),(23,10),(22,11)) AS job(version,step);
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (101,repeat('b',64),'deepseek-flash',27,10,3),(101,repeat('b',64),'deepseek-flash',27,10,4);
    FOREACH v IN ARRAY ARRAY[1,21,25,28,26] LOOP
        BEGIN
            INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
                VALUES (101,repeat('a',64),'deepseek-flash',v,10,1);
            RAISE EXCEPTION '并行清单接纳其他批次 %',v;
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (101,repeat('c',64),'deepseek-flash',21,10,1);
    FOREACH v IN ARRAY ARRAY[1,20,21,25,28,101] LOOP
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (101,repeat('c',64),'deepseek-flash',v,10,3) ON CONFLICT DO NOTHING;
        IF FOUND THEN RAISE EXCEPTION '串行步骤与调度并行 %',v; END IF;
    END LOOP;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (101,repeat('c',64),'deepseek-flash',24,10,2);
        RAISE EXCEPTION '调度尚未结算即开始并行';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE app.chat_usage SET status_code=20,input_tokens=step_no,output_tokens=0 WHERE event_key=repeat('a',64);
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (101,repeat('a',64),'deepseek-flash',25,10,12);
END $$;
SET LOCAL app.employee_id='102';
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage) THEN RAISE EXCEPTION 'B 读到 A 的登记'; END IF;
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (101,repeat('a',64),'deepseek-flash',26,10,1);
        RAISE EXCEPTION 'B 可替 A 登记';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
        VALUES (102,repeat('a',64),'deepseek-flash',26,10,1),(102,repeat('a',64),'deepseek-flash',27,10,2);
    IF (SELECT count(*) FROM app.chat_usage)<>2 THEN RAISE EXCEPTION '同号不同员工互相阻塞'; END IF;
END $$;
SET LOCAL app.employee_id='';
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage) THEN RAISE EXCEPTION '无身份可读到协作用量'; END IF;
END $$;
ROLLBACK;
BEGIN ISOLATION LEVEL REPEATABLE READ;
INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES (101,repeat('a',64),repeat('0',64));
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO $$ BEGIN
    BEGIN
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (101,repeat('a',64),'deepseek-flash',26,10,1);
        RAISE EXCEPTION '接受了可能漏读其他批次的事务快照';
    EXCEPTION WHEN invalid_transaction_state THEN NULL; END;
END $$;
ROLLBACK;
\echo 'PASS v16 受限并行、混批拒绝、逐步去重、串行保护和员工隔离'
