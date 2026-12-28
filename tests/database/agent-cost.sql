\set ON_ERROR_STOP on
-- 重装测试的临时库，先按同号 A/B/无身份复用连接，随后用受限管理角色检查脱敏汇总。
BEGIN;
SET LOCAL ROLE pilot_agent_admin;
DO $$ BEGIN
    IF app.agent_cost_summary() IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION '空账本不应返回合计'; END IF;
END $$;
RESET ROLE;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat('a',64),repeat('0',64) FROM app.employee_binding;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE subject bigint; invalid record; BEGIN
    FOR subject IN 101..102 LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        IF EXISTS(SELECT 1 FROM app.chat_usage) THEN RAISE EXCEPTION '同号串读另一员工用量'; END IF;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code)
            VALUES(subject,repeat('a',64),'deepseek-flash',1,10);
        BEGIN
            UPDATE app.chat_usage SET cost=0,status_code=20;
            RAISE EXCEPTION '业务角色可写入实付';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            PERFORM provider_request_id FROM app.chat_usage;
            RAISE EXCEPTION '业务角色可读对账编号';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        FOR invalid IN SELECT * FROM (VALUES
            (-1,11,10,0),(11,-1,10,0),(8,NULL,NULL,NULL),(NULL,2,NULL,NULL),
            (8,1,10,0),(8,3,10,0),(8,2,99,0),(8,2,10,-1),(8,2,NULL,0),
            (8,2,10,NULL),(NULL,NULL,10,0),(8,2,20,0.00001416),
            (2147483647,2147483647,NULL,NULL)) AS t(hit,miss,version,amount)
        LOOP
            BEGIN
                UPDATE app.chat_usage SET status_code=20,input_tokens=10,output_tokens=3,cache_hit_tokens=invalid.hit,
                    cache_miss_tokens=invalid.miss,price_version=invalid.version,estimated_cost=invalid.amount;
                RAISE EXCEPTION '错误的缓存或计价通过';
            EXCEPTION WHEN check_violation THEN NULL; END;
        END LOOP;
        BEGIN
            UPDATE app.chat_usage SET status_code=20,provider_request_id='private/value';
            RAISE EXCEPTION '非法编号通过';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.chat_usage SET status_code=20,provider_request_id='sk-synthetic';
            RAISE EXCEPTION '疑似凭据的编号通过';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.chat_usage SET status_code=CASE WHEN subject=101 THEN 20 ELSE 30 END,
            input_tokens=10,output_tokens=3,cache_hit_tokens=8,cache_miss_tokens=2,
            price_version=10,estimated_cost=0.00001416,provider_request_id='synthetic-'||subject;
        IF (SELECT count(*) FROM app.chat_usage WHERE employee_id=subject AND cache_hit_tokens=8
            AND cache_miss_tokens=2 AND estimated_cost=0.00001416 AND cost IS NULL)<>1
        THEN RAISE EXCEPTION '本人终态用量不符'; END IF;
        UPDATE app.chat_usage SET provider_request_id=NULL;
        IF FOUND THEN RAISE EXCEPTION '结算后允许改写'; END IF;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES(subject,repeat('a',64),'deepseek-flash',30,10,2);
        UPDATE app.chat_usage SET status_code=20,input_tokens=0,output_tokens=0,cache_hit_tokens=0,
            cache_miss_tokens=0,price_version=20,estimated_cost=0,provider_request_id='same' WHERE status_code=10;
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS(SELECT 1 FROM app.chat_usage) THEN RAISE EXCEPTION '无身份可见用量'; END IF;
    BEGIN
        PERFORM app.agent_cost_summary();
        RAISE EXCEPTION '员工能查看全局费用';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE pilot_owner;
DO $$ DECLARE args record; BEGIN
    IF app.reconcile_chat_cost('synthetic-101',10,3,0) IS DISTINCT FROM TRUE
    THEN RAISE EXCEPTION '实付为零未登记'; END IF;
    IF app.reconcile_chat_cost('synthetic-101',10,3,0) IS DISTINCT FROM FALSE
    THEN RAISE EXCEPTION '相同对账未幂等'; END IF;
    FOR args IN SELECT * FROM (VALUES
        ('synthetic-101',10,3,0.01),('same',0,0,0),('other',0,0,0),
        ('synthetic-102',10,2,0),('synthetic-102',11,3,0),('synthetic-102',10,3,-1),
        ('synthetic-102',10,3,0.00000000001),('synthetic-102',10,3,NULL),
        ('synthetic-102',10,3,'NaN'::numeric),('synthetic-102',10,3,10000000000::numeric)
    ) AS t(id,i,o,c)
    LOOP
        BEGIN
            PERFORM app.reconcile_chat_cost(args.id,args.i,args.o,args.c);
            RAISE EXCEPTION '歧义编号、非法金额、用量偏差或金额覆盖未拒绝';
        EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
    END LOOP;
    IF app.reconcile_chat_cost('synthetic-102',10,3,0.0000000001) IS DISTINCT FROM TRUE
    THEN RAISE EXCEPTION '失败请求实付登记失败'; END IF;
    IF (SELECT count(*) FROM app.chat_usage u JOIN app.audit_event a ON a.request_id=u.billing_request_id
        AND a.employee_id=u.employee_id WHERE a.audit_action_code=80 AND a.audit_outcome_code=10)<>2
    THEN RAISE EXCEPTION '实付审计重复或缺失'; END IF;
END $$;
INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no,created_at)
VALUES(101,repeat('a',64),'deepseek-flash',29,30,3,now()-interval '25 hours'),
      (101,repeat('a',64),'deepseek-flash',29,10,5,now());
RESET ROLE;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE report jsonb:=app.agent_cost_summary(); BEGIN
    IF jsonb_array_length(report)<>3 OR report::text ~ 'employee|session|event_key|synthetic-|same|aaaaaaaa|request'
       OR report->0 IS DISTINCT FROM '{"modelId":"deepseek-flash","templateVersion":1,"priceVersion":10,
           "calls":2,"completed":1,"failed":1,"pending":0,"inputTokens":20,"outputTokens":6,
           "cacheHitTokens":16,"cacheMissTokens":4,"usageCount":2,"cacheCount":2,
           "estimateCount":2,"estimatedCost":"0.0000283200","billedCount":2,"cost":"0.0000000001",
           "failedEstimateCount":1,"failedEstimatedCost":"0.0000141600"}'::jsonb
       OR NOT (report->1 @> '{"calls":1,"pending":1,"priceVersion":null,"estimatedCost":null,
           "cost":null,"inputTokens":null,"cacheHitTokens":null,"failedEstimatedCost":null}'::jsonb)
       OR NOT (report->2 @> '{"priceVersion":20,"estimatedCost":"0.0000000000","cost":null}'::jsonb)
    THEN RAISE EXCEPTION '金额、计数、时窗或匿名汇总不符'; END IF;
    BEGIN
        PERFORM 1 FROM app.chat_usage;
        RAISE EXCEPTION '管理角色可看原账本';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ DECLARE actor text; BEGIN
    FOREACH actor IN ARRAY ARRAY['pilot_app','pilot_worker','pilot_agent_admin'] LOOP
        IF has_function_privilege(actor,'app.reconcile_chat_cost(text,integer,integer,numeric)','EXECUTE')
           OR has_column_privilege(actor,'app.chat_usage','cost','UPDATE')
           OR has_column_privilege(actor,'app.chat_usage','billing_request_id','SELECT,UPDATE')
        THEN RAISE EXCEPTION '运行角色取得运维权限'; END IF;
    END LOOP;
END $$;
ROLLBACK;
\echo 'PASS v19 缓存拆分、估价、同号双向隔离、管理匿名汇总、实际费用唯一对账与审计'
