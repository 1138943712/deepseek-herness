\set ON_ERROR_STOP on
-- 空白专用库。仅调用 SQL，无模型凭据、网络或实际生图。撤销本事务的全部合成写入。
BEGIN;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.asset)
       OR EXISTS (SELECT 1 FROM app.image_quota WHERE version_no<>1)
    THEN RAISE EXCEPTION '生图用途验证仅可在独立空库执行'; END IF;
END $$;
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
VALUES (101,812,gen_random_uuid(),repeat('a',64),25,4,4),
       (102,812,gen_random_uuid(),repeat('b',64),25,4,4);
INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
VALUES (101,813,1,20,20,110,'测试甲',2),(102,814,1,20,20,110,'测试乙',2);

-- 仅在测试事务内创建，以实际应用权限执行。每个业务编号可在另一账号复用。
CREATE FUNCTION app.test_scope_task(seq integer,kind integer,scope integer,mode integer DEFAULT 20,
                                   ref_digest text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
    subject bigint:=app.employee_id();
    id uuid:=md5(subject::text||':'||seq::text)::uuid;
BEGIN
    INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
        execution_mode_code,input_type_code,request_text,stage_code,request_scope_code,reference_asset_id,reference_sha256)
    VALUES (subject,id,1,repeat('a',64),repeat(md5(seq::text),2),repeat('c',64),'gpt-image-2.6',
        mode,kind,'合成生图指令',10,scope,CASE WHEN kind=20 THEN 812 END,
        CASE WHEN kind=20 THEN COALESCE(ref_digest,repeat(CASE WHEN subject=101 THEN 'a' ELSE 'b' END,64)) END);
    UPDATE app.image_task SET execution_id=id,lease_until=clock_timestamp()+interval '30 seconds'
        WHERE employee_id=subject AND task_id=id;
    RETURN id;
END $$;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE
    subject bigint;
    id uuid;
BEGIN
    IF app.check_self_image_quota()<>50340 THEN RAISE EXCEPTION '无身份取得自助权限'; END IF;
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        IF app.check_self_image_quota()<>50340 THEN RAISE EXCEPTION '新安装自动放开'; END IF;
        id:=app.test_scope_task(1,10,20);
        IF app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('a',64),'[]')<>50340
        THEN RAISE EXCEPTION '初始额度取得自助提交权'; END IF;
        BEGIN
            PERFORM app.test_scope_task(2,10,20,10);
            RAISE EXCEPTION '模拟单取得自助用途';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            PERFORM app.test_scope_task(2,10,99);
            RAISE EXCEPTION '非法用途通过';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            PERFORM app.test_scope_task(2,20,20,20,repeat(CASE WHEN subject=101 THEN 'b' ELSE 'a' END,64));
            RAISE EXCEPTION '引用了另一人的同号素材';
        EXCEPTION WHEN foreign_key_violation THEN NULL; END;
        id:=app.test_scope_task(2,CASE WHEN subject=101 THEN 10 ELSE 20 END,NULL);
        BEGIN
            UPDATE app.image_task SET request_scope_code=20 WHERE employee_id=subject AND task_id=id;
            RAISE EXCEPTION '可把验收单改成自助';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            PERFORM app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('b',64),'[]',2);
            RAISE EXCEPTION '通用模板占用原验收名额';
        EXCEPTION WHEN check_violation THEN NULL; END;
        IF app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('b',64),'[]')<>200
        THEN RAISE EXCEPTION '原验收单被错误拒绝'; END IF;
    END LOOP;
END $$;
RESET ROLE;
-- 模拟管理员明确升级配置。关闭四项上限，保持旧批次和原尝试。
UPDATE app.image_quota SET version_no=2,day_count=NULL,month_count=NULL,day_amount=NULL,month_amount=NULL
    WHERE employee_id IN (101,102);
SET LOCAL ROLE pilot_app;
DO $$ DECLARE
    subject bigint;
    id uuid;
    attempt uuid;
    refs jsonb;
BEGIN
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        IF app.check_image_quota()<>42940 OR app.check_self_image_quota()<>200
        THEN RAISE EXCEPTION '旧名额与自助混淆'; END IF;
        id:=app.test_scope_task(3,CASE WHEN subject=101 THEN 10 ELSE 20 END,NULL);
        IF app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('c',64),'[]')<>42940
        THEN RAISE EXCEPTION '重复验收未拦截'; END IF;
        FOR i IN 4..6 LOOP
            id:=app.test_scope_task(i,CASE WHEN i=5 THEN 20 ELSE 10 END,20);
            attempt:=gen_random_uuid();
            BEGIN
                PERFORM set_config('app.employee_id',(203-subject)::text,true);
                PERFORM app.reserve_image(id,id,attempt,'test','node',repeat('e',64),'[]');
                RAISE EXCEPTION '越权代发';
            EXCEPTION WHEN insufficient_privilege THEN NULL; END;
            BEGIN
                refs:=jsonb_build_array(jsonb_build_object('memoryId',(915-subject)::text,'versionNo',1));
                PERFORM app.reserve_image(id,id,attempt,'test','node',repeat('e',64),refs);
                RAISE EXCEPTION '跨员工记忆被采用';
            EXCEPTION WHEN check_violation THEN NULL; END;
            refs:=jsonb_build_array(jsonb_build_object('memoryId',(712+subject)::text,'versionNo',1));
            BEGIN
                PERFORM app.reserve_image(id,id,attempt,'test','node',repeat('e',64),refs,99);
                RAISE EXCEPTION '允许未知模板';
            EXCEPTION WHEN check_violation THEN NULL; END;
            IF i=5 THEN
                BEGIN
                    PERFORM app.reserve_image(id,id,attempt,'test','node',repeat('e',64),refs,2);
                    RAISE EXCEPTION '参考图被误记为通用文生图';
                EXCEPTION WHEN check_violation THEN NULL; END;
            END IF;
            IF app.reserve_image(id,id,attempt,'test','node',repeat('e',64),refs,CASE WHEN i=4 THEN 2 ELSE 1 END)<>200
            THEN RAISE EXCEPTION '自助分支未通过'; END IF;
            BEGIN
                UPDATE app.image_attempt SET template_version=1 WHERE employee_id=subject AND attempt_id=attempt;
                RAISE EXCEPTION '应用角色能改写模板版本';
            EXCEPTION WHEN insufficient_privilege THEN NULL; END;
            BEGIN
                PERFORM app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('e',64),refs);
                RAISE EXCEPTION '自助单可重发';
            EXCEPTION WHEN insufficient_privilege THEN NULL; END;
            UPDATE app.image_attempt SET usage_data='{"credits":600}',cost=CASE WHEN i=4 THEN 0.10 END
                WHERE employee_id=subject AND attempt_id=attempt;
        END LOOP;
        IF (SELECT count(*) FROM app.image_attempt)<>4 OR
           (SELECT count(*) FROM app.image_attempt WHERE template_version=2)<>1 OR
           (SELECT count(*) FROM app.image_attempt WHERE template_version=1)<>3 OR
           (SELECT count(*) FROM app.image_attempt WHERE batch_id='87c432dc-4b70-48e3-8c1b-39fdf8fe229d'
                AND quota_version=2 AND usage_data='{"credits":600}')<>3 OR
           (SELECT count(*) FROM app.image_attempt WHERE batch_id='b74e82d1-358d-48ec-918e-923b7e246a70'
                AND quota_version=1)<>1 OR (SELECT count(cost) FROM app.image_attempt)<>1
        THEN RAISE EXCEPTION '用量、批次、原名额或费用不符'; END IF;
    END LOOP;
END $$;
RESET ROLE;
UPDATE app.image_quota SET version_no=3,day_count=0 WHERE employee_id=101;
UPDATE app.image_quota SET version_no=3,day_amount=1.00 WHERE employee_id=102;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE id uuid;
BEGIN
    PERFORM set_config('app.employee_id','101',true);
    id:=app.test_scope_task(7,10,20);
    IF app.check_self_image_quota()<>42940 OR
       app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('d',64),'[]')<>42940
    THEN RAISE EXCEPTION '忽略次数限制'; END IF;
    PERFORM set_config('app.employee_id','102',true);
    id:=app.test_scope_task(7,10,20);
    IF app.check_self_image_quota()<>50340 OR
       app.reserve_image(id,id,gen_random_uuid(),'test','node',repeat('d',64),'[]')<>50340
    THEN RAISE EXCEPTION '缺失可靠费用上界仍放行'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=102;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF app.check_self_image_quota()<>50340 OR EXISTS (SELECT 1 FROM app.image_attempt)
    THEN RAISE EXCEPTION '停用后仍可操作'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_attempt)<>8 OR
       (SELECT count(*) FROM app.audit_event WHERE audit_action_code=60 AND audit_outcome_code=10)<>8
    THEN RAISE EXCEPTION '审计或尝试次数不符'; END IF;
END $$;
-- 模拟无回执的自助任务。核对只记时间和审计，后到凭据可继续查原单。
SET LOCAL ROLE pilot_owner;
SET LOCAL app.employee_id='101';
DO $$ DECLARE
    original app.image_attempt;
BEGIN
    SELECT * INTO STRICT original FROM app.image_attempt
        WHERE employee_id=101 AND template_version=2;
    BEGIN
        PERFORM app.review_image_receipt(original.task_id,original.attempt_id,original.account_ref);
        RAISE EXCEPTION '已有用量仍允许核对';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;
UPDATE app.image_quota SET version_no=4,day_count=NULL WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
DO $$ DECLARE
    id uuid:=app.test_scope_task(8,10,20);
    attempt uuid:=gen_random_uuid();
BEGIN
    IF app.reserve_image(id,id,attempt,'test','node',repeat('a',64),'[]',2)<>200
    THEN RAISE EXCEPTION '未受理合成原单'; END IF;
    UPDATE app.image_task SET stage_code=30,result_code=30,next_at=NULL,execution_id=NULL,lease_until=NULL
        WHERE employee_id=101 AND task_id=id;
    BEGIN
        PERFORM app.review_image_receipt(id,attempt,'test');
        RAISE EXCEPTION '应用角色可直接核对';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL ROLE pilot_owner;
DO $$ DECLARE
    original app.image_attempt;
BEGIN
    SELECT * INTO STRICT original FROM app.image_attempt WHERE employee_id=101 AND quota_version=4;
    BEGIN
        PERFORM app.review_image_receipt(original.task_id,original.attempt_id,'wrong');
        RAISE EXCEPTION '错误的服务商账号被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    PERFORM app.review_image_receipt(original.task_id,original.attempt_id,original.account_ref);
    IF NOT EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=101 AND task_id=original.task_id
        AND reviewed_at IS NOT NULL AND stage_code=30 AND result_code=30)
       OR NOT EXISTS (SELECT 1 FROM app.audit_event WHERE employee_id=101 AND object_id=original.task_id::text
        AND audit_action_code=90 AND audit_outcome_code=10 AND reason_code=40401)
    THEN RAISE EXCEPTION '核对记录或审计缺失'; END IF;
    BEGIN
        PERFORM app.review_image_receipt(original.task_id,original.attempt_id,original.account_ref);
        RAISE EXCEPTION '重复登记核对';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SET LOCAL ROLE pilot_app;
SET LOCAL app.employee_id='102';
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task WHERE reviewed_at IS NOT NULL)
    THEN RAISE EXCEPTION '跨账号读取核对时间'; END IF;
END $$;
SET LOCAL app.employee_id='101';
DO $$ DECLARE
    original app.image_attempt;
BEGIN
    SELECT * INTO STRICT original FROM app.image_attempt WHERE employee_id=101 AND quota_version=4;
    INSERT INTO app.image_evidence(employee_id,attempt_id,provider_task_id,receipt_digest)
    VALUES (101,original.attempt_id,'late',repeat('a',64));
    UPDATE app.image_task SET execution_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '30 seconds'
        WHERE employee_id=101 AND task_id=original.task_id;
    IF EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=101 AND task_id=original.task_id AND reviewed_at IS NOT NULL)
    THEN RAISE EXCEPTION '迟到原单未恢复核对'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
\echo 'PASS 双账号自助生图、图文输入、验收旧名额、逐单计量、额度复核和跨员工拒绝'
