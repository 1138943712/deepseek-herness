\set ON_ERROR_STOP on
-- 仅在空白临时库中执行。同一连接切换 A、B 和无身份，测试数据全部回滚。
BEGIN;
SET LOCAL ROLE pilot_agent_admin;
DO $$ BEGIN
    IF app.agent_delivery_summary() IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION '空库不应返回交付记录'; END IF;
    BEGIN
        PERFORM delivery_reason_code FROM app.agent_step_event;
        RAISE EXCEPTION '管理角色能读取个人未交付记录';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat('a',64),repeat('0',64) FROM app.employee_binding;
INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,
    stage_code,step_no,budget_ms,recover_until,config_version)
    SELECT employee_id,repeat('a',64),gen_random_uuid(),1,repeat('b',64),repeat('c',64),40,2,0,now(),1
        FROM app.employee_binding;
SET LOCAL ROLE pilot_worker;
DO $$ BEGIN
    BEGIN
        PERFORM app.agent_delivery_summary();
        RAISE EXCEPTION '作业角色能查交付汇总';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE subject bigint; invalid record; BEGIN
    FOR subject IN 101..102 LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        BEGIN
            PERFORM app.agent_delivery_summary();
            RAISE EXCEPTION '员工能查交付汇总';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code,delivery_reason_code)
                VALUES(203-subject,repeat('a',64),2,290,20);
            RAISE EXCEPTION '员工能写入另一账号的未交付原因';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        FOR invalid IN SELECT * FROM (VALUES(290,0),(290,15),(290,80),(270,10),(280,70),(260,50)) t(kind,reason)
        LOOP
            BEGIN
                INSERT INTO app.agent_step_event(event_key,step_no,kind_code,delivery_reason_code)
                    VALUES(repeat('a',64),2,invalid.kind,invalid.reason);
                RAISE EXCEPTION '接受非法原因或无关步骤';
            EXCEPTION WHEN check_violation THEN NULL; END;
        END LOOP;
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('a',64),1,260);
        IF subject=101 THEN
            INSERT INTO app.agent_step_event(event_key,step_no,kind_code,delivery_reason_code)
                VALUES(repeat('a',64),4,290,20),(repeat('a',64),4,290,20);
        ELSE
            INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES(repeat('a',64),2,280);
        END IF;
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    BEGIN
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code,delivery_reason_code)
            VALUES(repeat('a',64),2,290,10);
        RAISE EXCEPTION '无身份能登记原因';
    EXCEPTION WHEN insufficient_privilege OR not_null_violation THEN NULL; END;
END $$;
RESET ROLE;
-- A 的四步含部分估算和已确认零元，B 的两步估算及实付均已知。旧版无补全编号。
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no,
    input_tokens,output_tokens,cache_hit_tokens,cache_miss_tokens,price_version,estimated_cost,cost)
    SELECT uid,repeat('a',64),'deepseek-flash',template,20,step,10,3,8,2,10,0.00001416,amount
    FROM (VALUES(101,26,1,0),(101,27,2,NULL),(102,29,1,0.01),(102,30,2,0.02)) t(uid,template,step,amount);
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
    VALUES(101,repeat('a',64),'deepseek-flash',28,20,3),(101,repeat('a',64),'deepseek-flash',30,20,4);
SET LOCAL ROLE pilot_agent_admin;
DO $$ BEGIN
    IF app.agent_delivery_summary() IS DISTINCT FROM '[
        {"outcomeCode":10,"reasonCode":null,"runs":1,"calls":2,"failedCalls":0,
         "estimateCount":2,"estimatedCost":"0.0000283200","billedCount":2,"cost":"0.0300000000",
         "unestimatedRuns":0,"unbilledRuns":0},
        {"outcomeCode":20,"reasonCode":20,"runs":1,"calls":4,"failedCalls":0,
         "estimateCount":2,"estimatedCost":"0.0000283200","billedCount":1,"cost":"0.0000000000",
         "unestimatedRuns":1,"unbilledRuns":1}]'::jsonb
    THEN RAISE EXCEPTION '同号混账、整轮计费、未知金额、重复事件或匿名字段不符'; END IF;
END $$;
RESET ROLE;
-- 旧版澄清、阶段优先、同一步多个诊断、不同分支各自失败、未保存约束的旧版及跨窗口场景。
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT 101,lpad(n::text,64,'0'),repeat('0',64) FROM generate_series(1,18) n;
INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,
    stage_code,step_no,budget_ms,recover_until,config_version,checkpoint)
    SELECT 101,lpad(n::text,64,'0'),gen_random_uuid(),1,repeat('b',64),repeat('c',64),stage,2,0,now(),1,
        CASE WHEN stage=30 THEN 'synthetic'::bytea END
    FROM (VALUES(1,40),(2,50),(3,70),(4,80),(5,60),(6,60),(7,60),(8,60),(9,60),
        (10,30),(11,40),(12,40),(13,40),(14,40),(15,40),(16,40),(18,40)) t(n,stage);
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code)
    SELECT 101,lpad(n::text,64,'0'),1,260 FROM generate_series(1,10) n;
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code)
    SELECT 101,lpad(n::text,64,'0'),step,kind
    FROM (VALUES(1,2,290),(2,2,270),(5,1,80),(5,1,100),(5,1,230),(5,2,70),
        (6,1,70),(7,1,90),(8,1,120),(9,1,80),(10,2,280),(12,2,270),(12,2,290),
        (13,2,270),(14,2,270),(15,2,270),(16,2,270),(17,2,270),(18,2,270)) t(n,step,kind);
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no,created_at)
    SELECT 101,lpad(n::text,64,'0'),'deepseek-flash',template,status,step,now()+offset_h*interval '1 hour'
    FROM (VALUES(5,26,30,1,0),(5,27,30,2,0),(11,26,20,1,0),(12,29,20,1,0),
        (13,26,20,1,-25),(13,30,20,4,0),(14,29,20,1,1),(15,21,20,1,0),
        (16,30,20,2,0),(17,29,20,1,0),(18,29,20,1,0)) t(n,template,status,step,offset_h);
INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code,occurred_at)
    VALUES(101,lpad('16',64,'0'),1,260,now()-interval '25 hours');
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE report jsonb:=app.agent_delivery_summary(); BEGIN
    IF jsonb_array_length(report)<>13 OR report::text ~ 'employee|session|event_key|marker|reasonText|modelId'
       OR report->0->>'runs'<>'2' OR report->0->>'calls'<>'3'
       OR report->11->>'outcomeCode'<>'30' OR report->11->>'unestimatedRuns'<>'0'
       OR report->12->>'outcomeCode'<>'40' OR report->12->>'runs'<>'3'
       OR NOT (report->6 @> '{"outcomeCode":20,"reasonCode":120}'::jsonb)
       OR NOT (report->5 @> '{"outcomeCode":20,"reasonCode":110,"runs":1,"calls":2,"failedCalls":2,
         "unestimatedRuns":1,"unbilledRuns":1,"estimatedCost":null,"cost":null}'::jsonb)
       OR EXISTS(SELECT FROM generate_series(80,160,10) reason WHERE NOT (report @>
           jsonb_build_array(jsonb_build_object('outcomeCode',20,'reasonCode',reason,'runs',1))))
    THEN RAISE EXCEPTION '旧数据、阶段、失败主因、冲突结果、匿名字段或时间窗口不符'; END IF;
END $$;
ROLLBACK;
\echo 'PASS v20 同号双员工整轮费用、主因去重、未知与零、匿名权限、旧版及跨窗隔离'
