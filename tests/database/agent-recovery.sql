BEGIN;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE u text; BEGIN
    FOREACH u IN ARRAY ARRAY['101','102'] LOOP
        PERFORM set_config('app.employee_id',u,true);
        INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES(u::bigint,repeat('9',64),repeat('a',64));
        INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,stage_code,
            step_no,budget_ms,execution_id,lease_until,recover_until,config_version,checkpoint)
        SELECT employee_id,repeat('9',64),md5('shared')::uuid,auth_version,repeat('1',64),repeat('8',64),10,
            1,50000,gen_random_uuid(),now()+interval '10 seconds',now()+interval '24 hours',1,'test'
        FROM app.employee_binding WHERE employee_id=u::bigint;
        IF (SELECT count(*) FROM app.agent_run)<>1 OR EXISTS(SELECT FROM app.agent_run WHERE employee_id<>u::bigint)
        THEN RAISE EXCEPTION '断点跨账号可读'; END IF;
        UPDATE app.agent_run SET stage_code=20 WHERE employee_id<>u::bigint;
        IF FOUND THEN RAISE EXCEPTION '断点跨账号可写'; END IF;
        BEGIN
            UPDATE app.agent_run SET stage_code=99;
            RAISE EXCEPTION '错误阶段被接受';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.agent_run SET stage_code=70,execution_id=NULL,lease_until=NULL;
            RAISE EXCEPTION '过期后未清理';
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS(SELECT FROM app.agent_run) THEN RAISE EXCEPTION '无身份可读取断点'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM app.agent_run WHERE employee_id=101 AND stage_code=80 AND checkpoint IS NULL)
      OR NOT EXISTS(SELECT 1 FROM app.agent_run WHERE employee_id=102 AND stage_code=10)
    THEN RAISE EXCEPTION '停用账户未正确失效'; END IF;
END $$;
ROLLBACK;
\echo 'PASS v14 断点阶段约束、未授权、跨账号同号读写隔离与撤权清理'
