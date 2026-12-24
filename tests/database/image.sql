\set ON_ERROR_STOP on
-- 只在专用空库执行，不读取服务商凭据。模拟一次 A、B 双账号验收，所有写入回滚。
BEGIN;
DO $$
DECLARE
    expr text;
    s integer;
    r integer;
    allowed boolean;
    accepted integer:=0;
BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.asset)
       OR EXISTS (SELECT 1 FROM app.employee_binding WHERE status_code<>10 OR auth_version<>1)
    THEN RAISE EXCEPTION '生图回归仅限未使用的独立空库'; END IF;
    SELECT pg_get_expr(conbin,conrelid) INTO STRICT expr FROM pg_constraint
        WHERE conrelid='app.image_task'::regclass AND conname='ck_image_task_pair';
    FOREACH s IN ARRAY ARRAY[10,20,30,40,50] LOOP
        FOREACH r IN ARRAY ARRAY[10,20,30,NULL] LOOP
            EXECUTE 'SELECT ('||expr||') IS NOT FALSE FROM (SELECT $1 AS stage_code,$2 AS result_code) t'
                INTO allowed USING s,r;
            IF allowed IS DISTINCT FROM (CASE WHEN s=50 THEN COALESCE(r IN (10,20),false)
                WHEN s=30 THEN r IS NULL OR r=30 ELSE r IS NULL END)
            THEN RAISE EXCEPTION '状态组合校验异常 % %',s,r; END IF;
            IF allowed THEN accepted:=accepted+1; END IF;
        END LOOP;
    END LOOP;
    IF accepted<>7 THEN RAISE EXCEPTION '状态组合数不对'; END IF;
END $$;

INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
VALUES (101,812,gen_random_uuid(),repeat('a',64),25,4,4),
       (102,812,gen_random_uuid(),repeat('b',64),25,4,4),
       (102,814,gen_random_uuid(),repeat('b',64),25,4,4);
INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
VALUES (101,812,1,20,20,110,'试点 A',2),(102,814,1,20,20,110,'试点 B',2);
-- 本次金额上限与上界恰好相同，未知回执保留预占。
UPDATE app.image_quota SET day_amount=0.5,month_amount=0.5,upper_cost=0.5,version_no=2 WHERE employee_id=101;

-- J04b 将 A 的模拟提交时间固定在上月最后一秒，本月才到达重复账单。测试时钟随事务回滚。
CREATE FUNCTION app.test_last_month() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.business_date:=date_trunc('month',CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date-1;
    NEW.created_at:=(NEW.business_date + time '23:59:59') AT TIME ZONE 'Asia/Shanghai';
    RETURN NEW;
END $$;
CREATE TRIGGER test_last_month BEFORE INSERT ON app.image_attempt
    FOR EACH ROW WHEN (NEW.employee_id=101 AND NEW.batch_id IS NOT NULL)
    EXECUTE FUNCTION app.test_last_month();

-- S06a 只在本事务模拟提交审计已经写入、额度审计随后失败。不能留下名额、尝试或成功审计。
CREATE FUNCTION app.test_reject_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.audit_action_code=80 AND current_setting('test.reject_audit',true)='1'
    THEN RAISE EXCEPTION '合成额度审计不可用' USING ERRCODE='P5001'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER test_reject_settlement BEFORE INSERT ON app.audit_event
    FOR EACH ROW EXECUTE FUNCTION app.test_reject_settlement();

SET LOCAL ROLE pilot_app;
DO $$
DECLARE
    subject bigint;
    key uuid;
    session_hash text:=repeat('1',64);
    sample_hash text:=repeat('3',64);
    execution uuid;
    attempt uuid;
    code integer;
    prefix text;
BEGIN
    IF app.check_image_quota()<>50340 THEN RAISE EXCEPTION '无身份预检通过'; END IF;
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        key:=gen_random_uuid();
        execution:=gen_random_uuid();
        attempt:=gen_random_uuid();
        prefix:=CASE WHEN subject=101 THEN 'a' ELSE 'b' END;
        PERFORM set_config('test.'||prefix||'_image',key::text,true);
        PERFORM set_config('test.'||prefix||'_execution',execution::text,true);
        IF app.check_image_quota()<>200 THEN RAISE EXCEPTION '额度预检误拒'; END IF;
        INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,
            model_id,execution_mode_code,input_type_code,request_text,reference_asset_id,reference_sha256,stage_code)
        VALUES (subject,key,1,session_hash,sample_hash,sample_hash,'gpt-image-2.6',20,
            CASE WHEN subject=101 THEN 10 ELSE 20 END,'测试',
            CASE WHEN subject=102 THEN 812 END,CASE WHEN subject=102 THEN repeat('b',64) END,10);
        BEGIN
            INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,
                model_id,execution_mode_code,input_type_code,request_text,stage_code)
            VALUES (subject,gen_random_uuid(),1,session_hash,sample_hash,sample_hash,'gpt-image-2.6',10,10,'重复',10);
            RAISE EXCEPTION '重复原消息未被拒绝';
        EXCEPTION WHEN unique_violation THEN NULL; END;
        BEGIN
            INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,
                model_id,execution_mode_code,input_type_code,request_text,reference_asset_id,reference_sha256,stage_code)
            VALUES (subject,gen_random_uuid(),1,session_hash,repeat('4',64),sample_hash,'gpt-image-2.6',10,20,
                '同号错图',812,repeat(CASE WHEN subject=101 THEN 'b' ELSE 'a' END,64),10);
            RAISE EXCEPTION '跨员工同号素材摘要未拒绝';
        EXCEPTION WHEN foreign_key_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET execution_mode_code=10;
            RAISE EXCEPTION '运行角色能更换外发模式';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET employee_id=203-subject;
            RAISE EXCEPTION '允许更改归属';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.image_quota SET day_count=10;
            RAISE EXCEPTION '运行角色能修改额度';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET stage_code=50,result_code=10,output_asset_id=812;
            RAISE EXCEPTION '排队任务跳到成功';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET result_code=99;
            RAISE EXCEPTION '非法结果码被接受';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET stage_code=NULL;
            RAISE EXCEPTION '允许空阶段';
        EXCEPTION WHEN not_null_violation OR check_violation THEN NULL; END;
        UPDATE app.image_task SET execution_id=execution,lease_until=clock_timestamp()+interval '30 seconds'
            WHERE employee_id=subject AND task_id=key;
        BEGIN
            PERFORM 1 FROM app.audit_event;
            RAISE EXCEPTION '应用角色能访问审计表';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.audit_event SET audit_outcome_code=10;
            RAISE EXCEPTION '应用角色能改写审计表';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        PERFORM set_config('test.reject_audit','1',true);
        BEGIN
            PERFORM app.reserve_image(key,execution,attempt,'account-v1','mock',sample_hash,'[]');
            RAISE EXCEPTION '额度审计失败却仍取得发送权';
        EXCEPTION WHEN SQLSTATE 'P5001' THEN NULL; END;
        PERFORM set_config('test.reject_audit','0',true);
        IF EXISTS (SELECT 1 FROM app.image_attempt) OR app.check_image_quota()<>200
           OR NOT EXISTS (SELECT 1 FROM app.image_task WHERE task_id=key AND stage_code=10
               AND result_code IS NULL AND request_text IS NOT NULL)
        THEN RAISE EXCEPTION '审计失败后存在提交或名额残留'; END IF;
        BEGIN
            code:=app.reserve_image(key,execution,attempt,'account-v1','mock',sample_hash,
                jsonb_build_array(jsonb_build_object('memoryId',CASE WHEN subject=101 THEN '814' ELSE '812' END,'versionNo',1)));
            RAISE EXCEPTION '采用他人记忆';
        EXCEPTION WHEN check_violation THEN NULL; END;
        code:=app.reserve_image(key,execution,attempt,'account-v1','mock',sample_hash,
            jsonb_build_array(jsonb_build_object('memoryId',CASE WHEN subject=101 THEN '812' ELSE '814' END,'versionNo',1)));
        IF code<>200 OR app.check_image_quota()<>42940
           OR (SELECT count(*) FROM app.image_attempt)<>1 OR (SELECT count(*) FROM app.image_task)<>1
           OR EXISTS (SELECT 1 FROM app.image_task WHERE stage_code<>20 OR request_text IS NOT NULL)
        THEN RAISE EXCEPTION '提交权或隔离异常'; END IF;
        BEGIN
            PERFORM app.reserve_image(key,execution,gen_random_uuid(),'account-v1','mock',sample_hash,'[]');
            RAISE EXCEPTION '可登记第二笔';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        UPDATE app.image_task SET stage_code=30,result_code=30,next_at=NULL WHERE task_id=key;
        BEGIN
            UPDATE app.image_attempt SET provider_task_id='00012';
            RAISE EXCEPTION '无凭据可绑定原单';
        EXCEPTION WHEN check_violation THEN NULL; END;
        INSERT INTO app.image_evidence(employee_id,attempt_id,provider_task_id,receipt_digest)
        VALUES (subject,attempt,'00012',sample_hash) ON CONFLICT DO NOTHING;
        INSERT INTO app.image_evidence(employee_id,attempt_id,provider_task_id,receipt_digest)
        VALUES (subject,attempt,'00012',sample_hash) ON CONFLICT DO NOTHING;
        IF (SELECT count(*) FROM app.image_evidence)<>1 THEN RAISE EXCEPTION '证据未去重'; END IF;
        IF EXISTS (SELECT 1 FROM app.image_attempt WHERE cost IS NOT NULL OR
                    (subject=101 AND reserved_cost IS DISTINCT FROM 0.5))
        THEN RAISE EXCEPTION '未知费用被填实或预占丢失'; END IF;
        IF subject=101 THEN
            UPDATE app.image_attempt SET provider_task_id='00012';
            UPDATE app.image_task SET result_code=NULL WHERE task_id=key;
            UPDATE app.image_task SET stage_code=40 WHERE task_id=key;
        ELSE
            BEGIN
                UPDATE app.image_attempt SET provider_task_id='00012';
                RAISE EXCEPTION '同一原单被关联两次';
            EXCEPTION WHEN unique_violation THEN NULL; END;
        END IF;
        INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,
            model_id,execution_mode_code,input_type_code,request_text,stage_code)
        VALUES (subject,gen_random_uuid(),1,session_hash,repeat('2',64),sample_hash,'gpt-image-2.6',10,10,'排队',10);
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.image_attempt)
       OR EXISTS (SELECT 1 FROM app.image_evidence)
    THEN RAISE EXCEPTION '无身份能查看任务或费用'; END IF;
END $$;
RESET ROLE;
DO $$ DECLARE
    subject bigint;
BEGIN
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        IF (SELECT count(*) FROM app.image_task t JOIN app.image_attempt a USING (employee_id,task_id)
              JOIN app.audit_event e ON e.employee_id=t.employee_id AND e.request_id=t.execution_id
              WHERE t.employee_id=subject AND e.executor='pilot_app' AND e.audit_outcome_code=10 AND
                 ((e.audit_action_code=60 AND e.object_id=t.task_id::text)
                 OR (e.audit_action_code=80 AND e.object_id=a.attempt_id::text)))<>2
        THEN RAISE EXCEPTION '审计关联异常，回滚后残留或缺少提交及额度记录'; END IF;
    END LOOP;
END $$;
\echo 'PASS S06a 双账号额度审计写失败，发送权、尝试和成功审计全部回滚'
-- 用保存点检查明确免费与费用未知的区别，不影响后续超额测试。
SAVEPOINT free_check;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
UPDATE app.image_attempt SET cost=0;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.image_attempt WHERE cost=0) THEN RAISE EXCEPTION '明确零费用未保留'; END IF;
END $$;
ROLLBACK TO free_check;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.image_attempt)
    THEN RAISE EXCEPTION '停用账号还能查看原单'; END IF;
    PERFORM set_config('app.reconcile','1',true);
    IF (SELECT count(*) FROM app.image_task)<>1 OR EXISTS (SELECT 1 FROM app.asset)
       OR EXISTS (SELECT 1 FROM app.image_task WHERE stage_code<>40)
    THEN RAISE EXCEPTION '停用保全范围错误'; END IF;
    PERFORM app.archive_disabled_image(current_setting('test.a_image')::uuid,current_setting('test.a_execution')::uuid,
        888,gen_random_uuid(),repeat('f',64),85,8,8);
    IF EXISTS (SELECT 1 FROM app.asset) OR EXISTS (SELECT 1 FROM app.image_task)
    THEN RAISE EXCEPTION '保全后停用账号可见成品'; END IF;
    PERFORM set_config('app.reconcile','',true);
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.asset WHERE asset_id=888)
       OR NOT EXISTS (SELECT 1 FROM app.image_task WHERE stage_code=10 AND frozen_at IS NOT NULL AND request_text IS NULL)
       OR NOT EXISTS (SELECT 1 FROM app.image_task WHERE stage_code=50 AND result_code=10 AND output_asset_id=888)
    THEN RAISE EXCEPTION '冻结或归档失效'; END IF;
    BEGIN
        UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=50001 WHERE stage_code=50;
        RAISE EXCEPTION '迟到失败覆盖成功';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE app.image_attempt SET cost=0.7;
    UPDATE app.image_attempt SET cost=0.7;
    BEGIN
        UPDATE app.image_attempt SET cost=0;
        RAISE EXCEPTION '账单被覆盖';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;
DO $$
DECLARE
    q app.image_quota;
    day_key date;
    i integer;
BEGIN
    SELECT * INTO q FROM app.image_quota WHERE employee_id=101;
    IF q.paused_at IS NULL OR (SELECT count(*) FROM app.audit_event WHERE audit_action_code=80
       AND audit_outcome_code=30 AND employee_id=101)<>1 THEN RAISE EXCEPTION '超预占未暂停或重复结算'; END IF;
    q.paused_at:=NULL;
    SELECT business_date INTO day_key FROM app.image_attempt WHERE employee_id=101;
    IF day_key IS DISTINCT FROM date_trunc('month',CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date-1
       OR (SELECT sum(COALESCE(cost,reserved_cost)) FROM app.image_attempt WHERE employee_id=101
           AND business_date=day_key) IS DISTINCT FROM 0.7
    THEN RAISE EXCEPTION '跨期账单未归入原业务日或重复结算'; END IF;
    q.day_count:=2; q.month_count:=2; q.day_amount:=1.2; q.month_amount:=1.2; q.upper_cost:=0.5;
    IF app.image_limit(q,day_key)<>200 THEN RAISE EXCEPTION '刚好等于上限未通过'; END IF;
    FOR i IN 1..4 LOOP
        CASE i
            WHEN 1 THEN q.day_count:=1;
            WHEN 2 THEN q.month_count:=1;
            WHEN 3 THEN q.day_amount:=1.19;
            WHEN 4 THEN q.month_amount:=1.19;
        END CASE;
        IF app.image_limit(q,day_key)<>42940 OR app.image_limit(q,day_key+1)<>200
        THEN RAISE EXCEPTION '额度 % 或跨月归属异常',i; END IF;
        q.day_count:=2; q.month_count:=2; q.day_amount:=1.2; q.month_amount:=1.2;
    END LOOP;
    q.upper_cost:=NULL;
    IF app.image_limit(q,day_key)<>50340 THEN RAISE EXCEPTION '金额上界未知仍通过'; END IF;
END $$;

-- v5 限定停用员工、原提交执行者和当前租约，不允许把未知原单标记为明确失败。
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','102',true);
DO $$ DECLARE
    id uuid;
    executor uuid:=gen_random_uuid();
BEGIN
    UPDATE app.image_task SET execution_id=executor,lease_until=clock_timestamp()+interval '30 seconds'
        WHERE employee_id=102 AND stage_code=10 RETURNING task_id INTO STRICT id;
    PERFORM set_config('test.failing',id::text,true);
    PERFORM set_config('test.executor',executor::text,true);
    IF app.reserve_image(id,executor,gen_random_uuid(),'mock','test',repeat('7',64),'[]')<>200
    THEN RAISE EXCEPTION '模拟预占失败'; END IF;
    PERFORM set_config('app.reconcile','1',true);
    BEGIN
        PERFORM app.fail_disabled_image(id,executor,40301);
        RAISE EXCEPTION '启用账号能走停用写入入口';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=102;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE
    id uuid:=current_setting('test.failing')::uuid;
    executor uuid:=current_setting('test.executor')::uuid;
BEGIN
    BEGIN
        PERFORM app.fail_disabled_image(id,gen_random_uuid(),40301);
        RAISE EXCEPTION '非当前执行者能写失败';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM app.fail_disabled_image(current_setting('test.b_image')::uuid,current_setting('test.b_execution')::uuid,40030);
        RAISE EXCEPTION '回执冲突仍能判定失败';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM app.fail_disabled_image(id,executor,40030);
        RAISE EXCEPTION '缺少原单仍能判定明确拒绝';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM app.fail_disabled_image(id,executor,40301);
    IF EXISTS (SELECT 1 FROM app.image_task WHERE task_id=id)
    THEN RAISE EXCEPTION '结束的任务对停用账号可见'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.image_task t JOIN app.audit_event e
       ON t.employee_id=e.employee_id AND t.task_id::text=e.object_id
       WHERE t.task_id=current_setting('test.failing')::uuid AND t.employee_id=102
         AND t.stage_code=50 AND t.result_code=20 AND t.failure_code=40301
         AND e.request_id=current_setting('test.executor')::uuid AND e.audit_action_code=70
         AND e.audit_outcome_code=30 AND e.reason_code=40301)
    THEN RAISE EXCEPTION '停用失败未关闭任务或缺少同事务审计'; END IF;
END $$;
ROLLBACK;
\echo 'PASS 20 种组合、跨账号隔离、冻结、保全、停用后终止、原单、额度与超额结算'
