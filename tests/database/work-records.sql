\set ON_ERROR_STOP on
-- 只使用临时库新建记录，事务结束全部回滚。A/B 的会话键和事件号刻意相同。
BEGIN;
INSERT INTO app.memory_event(employee_id,event_key,session_key)
    SELECT employee_id,repeat(i::text,64),repeat('f',64) FROM app.employee_binding CROSS JOIN generate_series(1,5) i;
INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,memory_revision,input_hash,
    stage_code,step_no,budget_ms,recover_until,config_version,checkpoint)
    SELECT employee_id,repeat('1',64),gen_random_uuid(),auth_version,repeat('2',64),repeat('3',64),
        30,1,0,clock_timestamp()+interval '1 hour',1,'x' FROM app.employee_binding;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE uid bigint; other_uid bigint; code integer;
BEGIN
    FOR uid,other_uid IN VALUES(101,102),(102,101) LOOP
        PERFORM set_config('app.employee_id',uid::text,true);
        INSERT INTO app.agent_work(employee_id,id,event_key,auth_version,root_id,version_no,ciphertext)
            VALUES(uid,md5(uid::text)::uuid,repeat('1',64),1,md5(uid::text)::uuid,1,repeat('d',72)::bytea);
        IF EXISTS(SELECT FROM app.agent_work) THEN RAISE EXCEPTION '提前读取待交付版本'; END IF;
        UPDATE app.agent_run SET stage_code=40,checkpoint=NULL WHERE event_key=repeat('1',64);
        INSERT INTO app.agent_step_event(event_key,step_no,kind_code)
            VALUES(repeat('1',64),1,CASE WHEN uid=101 THEN 270 ELSE 280 END);
        IF (SELECT count(*) FROM app.work_steps(repeat('1',64)))<>1 OR
           (SELECT kind_code FROM app.work_steps(repeat('1',64)))<>(CASE WHEN uid=101 THEN 270 ELSE 280 END)
        THEN RAISE EXCEPTION '任务步骤归属错误'; END IF;
        IF (SELECT count(*) FROM app.agent_work)<>1 OR EXISTS(SELECT FROM app.agent_lesson)
        THEN RAISE EXCEPTION '本人版本不可用或看见他人经验'; END IF;
        BEGIN
            INSERT INTO app.agent_lesson(employee_id,id,work_id,auth_version,style_code)
                VALUES(uid,gen_random_uuid(),md5(other_uid::text)::uuid,1,10);
            RAISE EXCEPTION '允许使用他人方案';
        EXCEPTION WHEN insufficient_privilege OR foreign_key_violation THEN NULL; END;
        BEGIN
            INSERT INTO app.agent_lesson(employee_id,id,work_id,auth_version,style_code,status_code)
                VALUES(uid,gen_random_uuid(),md5(uid::text)::uuid,1,10,20);
            RAISE EXCEPTION '允许直接生效';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        FOREACH code IN ARRAY ARRAY[10,20,30,40,50,60,99,NULL] LOOP
            BEGIN
                INSERT INTO app.agent_lesson(employee_id,id,work_id,auth_version,style_code)
                    VALUES(uid,gen_random_uuid(),md5(uid::text)::uuid,1,code);
                IF code=99 OR code IS NULL THEN RAISE EXCEPTION '接受非法建议'; END IF;
            EXCEPTION WHEN check_violation OR not_null_violation THEN
                IF code IS NOT NULL AND code<>99 THEN RAISE; END IF;
            END;
        END LOOP;
        IF (SELECT count(*) FROM app.agent_lesson WHERE status_code=10)<>6 THEN RAISE EXCEPTION '授权范围或默认状态错误'; END IF;
        BEGIN
            UPDATE app.agent_lesson SET status_code=99,version_no=version_no+1;
            RAISE EXCEPTION '允许未知状态';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.agent_lesson SET status_code=20;
            RAISE EXCEPTION '允许越过并发检查';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.agent_work SET ciphertext=repeat('x',64)::bytea;
            RAISE EXCEPTION '允许修改历史结果';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.agent_run SET parent_work_id=gen_random_uuid();
            RAISE EXCEPTION '允许改写原始来源';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        UPDATE app.agent_lesson SET status_code=20,version_no=2 WHERE style_code=10;
        UPDATE app.agent_lesson SET status_code=30,version_no=3 WHERE style_code=10;
        IF EXISTS(SELECT FROM app.agent_work WHERE employee_id<>uid) THEN RAISE EXCEPTION '跨员工读取'; END IF;
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS(SELECT FROM app.agent_work) OR EXISTS(SELECT FROM app.agent_lesson)
       OR EXISTS(SELECT FROM app.work_steps(repeat('1',64))) THEN RAISE EXCEPTION '无身份读取'; END IF;
END $$;
RESET ROLE;
ALTER TABLE app.agent_lesson DISABLE TRIGGER lesson_edit_guard;
UPDATE app.agent_lesson SET changed_at=clock_timestamp()-interval '31 days' WHERE employee_id=101;
ALTER TABLE app.agent_lesson ENABLE TRIGGER lesson_edit_guard;
SELECT app.prune_memory();
DO $$ BEGIN
    IF (SELECT count(*) FROM app.agent_lesson WHERE employee_id=101)<>1
       OR (SELECT count(*) FROM app.agent_lesson WHERE employee_id=102)<>6
    THEN RAISE EXCEPTION '待确认经验到期清理错误'; END IF;
END $$;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='101';
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.agent_work) OR EXISTS(SELECT FROM app.agent_lesson)
       OR EXISTS(SELECT FROM app.work_steps(repeat('1',64))) THEN RAISE EXCEPTION '停权后仍可见'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.agent_work) OR EXISTS(SELECT FROM app.agent_lesson)
       OR EXISTS(SELECT FROM app.work_steps(repeat('1',64))) THEN RAISE EXCEPTION '重授权恢复旧数据'; END IF;
END $$;
ROLLBACK;
