\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE saved jsonb; token uuid:=gen_random_uuid(); BEGIN
    IF app.agent_policy_snapshot()->>'maxSteps'<>'8' OR jsonb_array_length(app.agent_overview())<>7
    THEN RAISE EXCEPTION '策略或聚合初始值错误'; END IF;
    saved:=app.agent_policy_save(token,48,1,12,180000,90000,8192,0,0,0,false,'{20,50}');
    IF saved->>'configVersion'<>'2' OR saved->>'recoveryHours'<>'48' OR saved->>'maxSteps'<>'12'
      OR saved->'disabledTools'<>'[20,50]'::jsonb OR saved->'memoryEnabled'<>'false'::jsonb
      OR app.agent_policy_save(gen_random_uuid(),24,1,8,90000,45000,4096,1,2,2,true,'{}') IS NOT NULL
    THEN RAISE EXCEPTION '乐观锁冲突、策略或保存结果不符'; END IF;
    BEGIN
        PERFORM app.agent_policy_save(token,24,2,8,90000,45000,4096,1,2,2,true,'{}');
        RAISE EXCEPTION '审计重复被接受';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_policy_save(gen_random_uuid(),24,2,8,90000,45000,4096,1,2,2,true,'{90,90}');
        RAISE EXCEPTION '重复工具被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_policy_save(gen_random_uuid(),24,2,8,90000,45000,4096,1,2,2,true,'{130}');
        RAISE EXCEPTION '未知工具被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_policy_save(gen_random_uuid(),24,2,8,5000,5001,4096,1,2,2,true,'{}');
        RAISE EXCEPTION '单次超时大于总预算';
    EXCEPTION WHEN check_violation THEN NULL; END;
    IF app.agent_policy_snapshot() IS DISTINCT FROM saved THEN RAISE EXCEPTION '拒绝后策略未一起回滚'; END IF;
    PERFORM app.agent_setting_save(gen_random_uuid(),24,2);
    IF app.agent_policy_snapshot()->>'configVersion'<>'3' OR app.agent_policy_snapshot()->>'maxSteps'<>'12'
    THEN RAISE EXCEPTION '旧时长接口重置了其他策略'; END IF;
    BEGIN
        PERFORM 1 FROM app.agent_step_event;
        RAISE EXCEPTION '管理员可读原始事件';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF (SELECT count(*) FROM app.agent_admin_audit WHERE audit_action_code=90)<>3
       OR (SELECT count(*) FROM app.agent_policy)<>2
    THEN RAISE EXCEPTION '策略变更与审计记录不符'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE u text; BEGIN
    PERFORM set_config('app.employee_id','',true);
    IF app.agent_runtime_policy() IS NOT NULL THEN RAISE EXCEPTION '未绑定仍可读策略'; END IF;
    FOREACH u IN ARRAY ARRAY['101','102'] LOOP
        PERFORM set_config('app.employee_id',u,true);
        IF app.agent_runtime_policy()->>'configVersion' IS DISTINCT FROM '3' THEN RAISE EXCEPTION '生效策略不一致'; END IF;
        INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES(u::bigint,repeat('c',64),repeat('a',64));
        INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,stage_code,
            step_no,budget_ms,recover_until,config_version,task_sources,progress)
        SELECT employee_id,repeat('c',64),md5('shared')::uuid,auth_version,repeat('1',64),repeat('8',64),
            CASE WHEN u='101' THEN 40 ELSE 60 END,12,180000,now()+interval '24 hours',1,
            convert_to(repeat(u,60),'UTF8'),to_jsonb(array_fill(1,ARRAY[64]))
        FROM app.employee_binding WHERE employee_id=u::bigint;
        IF (SELECT count(*) FROM app.agent_run)<>1 OR EXISTS(SELECT FROM app.agent_run WHERE task_sources<>convert_to(repeat(u,60),'UTF8'))
        THEN RAISE EXCEPTION '来源跨账号可读'; END IF;
        BEGIN
            UPDATE app.agent_run SET task_sources=convert_to(repeat('x',16385),'UTF8');
            RAISE EXCEPTION '允许超长来源';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.agent_run SET progress=to_jsonb(array_fill(1,ARRAY[65]));
            RAISE EXCEPTION '允许超长进度';
        EXCEPTION WHEN check_violation THEN NULL; END;
        INSERT INTO app.chat_usage(employee_id,event_key,model_id,template_version,status_code,step_no)
            VALUES (u::bigint,repeat('c',64),'deepseek-flash',1,10,12);
        IF u='101' THEN UPDATE app.chat_usage SET status_code=20,input_tokens=117,output_tokens=4; END IF;
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code,elapsed_ms,tool_code)
            VALUES (repeat('c',64),12,10,10,50),(repeat('c',64),12,10,20,60),
              (repeat('c',64),12,70,NULL,NULL),(repeat('c',64),12,70,NULL,NULL);
    END LOOP;
    BEGIN
        INSERT INTO app.agent_step_event(employee_id,event_key,step_no,kind_code) VALUES (101,repeat('c',64),1,10);
        RAISE EXCEPTION '允许替他人登记';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES (repeat('c',64),1,300);
        RAISE EXCEPTION '允许未知事件码';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_overview();
        RAISE EXCEPTION '员工可读跨账户汇总';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=102;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF app.agent_runtime_policy() IS NOT NULL THEN RAISE EXCEPTION '停用后仍可读策略'; END IF;
    BEGIN
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code) VALUES (repeat('c',64),1,10);
        RAISE EXCEPTION '停用后仍可登记';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.agent_run WHERE employee_id=102 AND task_sources IS NOT NULL)
      OR NOT EXISTS(SELECT FROM app.agent_run WHERE employee_id=101 AND task_sources IS NOT NULL)
    THEN RAISE EXCEPTION '停用未正确清除来源'; END IF;
END $$;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE report jsonb:=app.agent_overview(); BEGIN
    IF jsonb_array_length(report)<>7 OR report::text ~ 'employee|session|event_key|marker|sources|cccccccc'
       OR NOT (report->0 @> '{"tasks":2,"delivered":1,"unconfirmed":1,"steps":2,"completed":1,"pendingSteps":1,
        "inputTokens":117,"outputTokens":4,"unknownTokens":1,"events":[{"kind":10,"tool":50,"count":2,"avgMs":10},
        {"kind":10,"tool":60,"count":2,"avgMs":20},{"kind":70,"tool":null,"count":4,"avgMs":null}]}'::jsonb)
       OR NOT (report->1 @> '{"tasks":0,"steps":0,"inputTokens":null,"avgMs":null,"events":[]}'::jsonb)
    THEN RAISE EXCEPTION '管理聚合不正确或包含敏感字段'; END IF;
END $$;
ROLLBACK;
\echo 'PASS v15 配置联动、审计回滚、同号隔离、来源限长和撤权、步骤追加、只读脱敏汇总和未知用量'
