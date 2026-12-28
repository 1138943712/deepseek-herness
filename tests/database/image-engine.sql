\set ON_ERROR_STOP on
-- 仅用独立空库和合成元数据，不发起任何图片请求。
BEGIN;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.asset)
       OR EXISTS (SELECT 1 FROM app.employee_binding WHERE status_code<>10 OR auth_version<>1)
    THEN RAISE EXCEPTION '本地处理验证仅可在独立空库执行'; END IF;
END $$;
UPDATE app.image_quota SET version_no=2,day_count=NULL,month_count=NULL,day_amount=NULL,month_amount=NULL;
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
SELECT employee_id,n,gen_random_uuid(),repeat(md5(employee_id::text||':'||n::text),2),25,4,
    CASE WHEN n=923 THEN 5 ELSE 4 END
FROM app.employee_binding CROSS JOIN generate_series(921,923) n;

SET LOCAL ROLE pilot_app;
DO $$ DECLARE
    subject bigint;
    key uuid:=md5('local')::uuid;
    execution uuid;
    bad record;
BEGIN
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        execution:=gen_random_uuid();
        IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.image_quality)
        THEN RAISE EXCEPTION '切换账号后仍能查看他人本地任务'; END IF;
        -- 非法枚举、模拟、非自助、无首图分别拒绝。
        FOR bad IN SELECT * FROM (VALUES (99,20,20,20),(20,10,NULL,20),(20,20,NULL,20),(20,20,20,10))
            AS options(engine,mode,scope,input)
        LOOP
            BEGIN
                INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
                    execution_mode_code,request_scope_code,input_type_code,request_text,stage_code,
                    reference_asset_id,reference_sha256,engine_code)
                VALUES (subject,key,1,repeat('a',64),repeat('b',64),repeat('c',64),'gpt-image-2.6',
                    bad.mode,bad.scope,bad.input,'合成测试',10,CASE WHEN bad.input=20 THEN 921 END,
                    CASE WHEN bad.input=20 THEN repeat(md5(subject::text||':921'),2) END,bad.engine);
                RAISE EXCEPTION '错误组合被接纳 %',bad;
            EXCEPTION WHEN check_violation THEN NULL; END;
        END LOOP;
        BEGIN
            INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
                execution_mode_code,request_scope_code,input_type_code,request_text,stage_code,
                reference_asset_id,reference_sha256,engine_code)
            VALUES (subject,key,1,repeat('a',64),repeat('b',64),repeat('c',64),'gpt-image-2.6',20,20,20,
                '错误版本',10,921,repeat(md5((203-subject)::text||':921'),2),20);
            RAISE EXCEPTION '接受他人同号素材的摘要';
        EXCEPTION WHEN foreign_key_violation THEN NULL; END;
        INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
            execution_mode_code,request_scope_code,input_type_code,request_text,stage_code,
            reference_asset_id,reference_sha256,engine_code)
        SELECT subject,md5(kind)::uuid,1,repeat('a',64),repeat(md5(kind),2),repeat('c',64),'gpt-image-2.6',
            20,20,20,'合成测试',10,921,repeat(md5(subject::text||':921'),2),20
            FROM unnest(ARRAY['local','failed','revoked']) AS kind;
        INSERT INTO app.image_quality(employee_id,task_id,criteria) SELECT employee_id,task_id,'合成要求' FROM app.image_task;
        BEGIN
            UPDATE app.image_task SET engine_code=10 WHERE task_id=key;
            RAISE EXCEPTION '可切换外发';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.image_reference VALUES (subject,key,2,922,repeat(md5(subject::text||':922'),2));
            RAISE EXCEPTION '本地任务接受附加图';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET stage_code=50,result_code=10,progress=100,output_asset_id=922 WHERE task_id=key;
            RAISE EXCEPTION '没有领取即可归档';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.image_task SET execution_id=execution,lease_until=clock_timestamp()-interval '1 second';
        BEGIN
            UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=40020 WHERE task_id=key;
            RAISE EXCEPTION '过期执行者可收尾';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.image_task SET execution_id=execution,lease_until=clock_timestamp()+interval '30 seconds';
        IF (SELECT count(*) FROM app.image_task WHERE request_text='合成测试')<>3
           OR app.check_self_image_quota()<>200 THEN RAISE EXCEPTION '领取后指令丢失或测试额度异常'; END IF;
        BEGIN
            PERFORM app.reserve_image(key,execution,gen_random_uuid(),'test','node',repeat('d',64),'[]',1);
            RAISE EXCEPTION '本地任务可以预占外部提交';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET stage_code=50,result_code=10,progress=100,output_asset_id=923 WHERE task_id=key;
            RAISE EXCEPTION '成品可改变尺寸';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET stage_code=50,result_code=10,progress=100,output_asset_id=922,
                execution_id=gen_random_uuid() WHERE task_id=key;
            RAISE EXCEPTION '收尾可替换执行者';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.image_task SET stage_code=50,result_code=10,progress=100,output_asset_id=922 WHERE task_id=key;
        UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=40020 WHERE task_id=md5('failed')::uuid;
        UPDATE app.image_quality SET status_code=20 WHERE task_id=key;
        UPDATE app.image_quality SET status_code=30,summary=subject::text WHERE task_id=key;
        IF (SELECT count(*) FROM app.image_task WHERE stage_code=50 AND request_text IS NULL AND execution_id IS NULL
               AND lease_until IS NULL AND next_at IS NULL AND version_no=4 AND engine_code=20)<>2
           OR NOT EXISTS (SELECT 1 FROM app.image_quality WHERE status_code=30 AND summary=subject::text AND criteria IS NULL)
           OR NOT EXISTS (SELECT 1 FROM app.image_quality WHERE status_code=50 AND criteria IS NULL)
           OR EXISTS (SELECT 1 FROM app.image_attempt)
        THEN RAISE EXCEPTION '结果、质检、计费或临时数据清理异常'; END IF;
        UPDATE app.image_task SET progress=20 WHERE employee_id=203-subject;
        IF FOUND THEN RAISE EXCEPTION '可改写他人任务'; END IF;
        BEGIN
            UPDATE app.image_task SET progress=20 WHERE task_id=key;
            RAISE EXCEPTION '可改写终态';
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=101 AND frozen_at IS NOT NULL
                   AND execution_id IS NULL AND request_text IS NULL)
       OR NOT EXISTS (SELECT 1 FROM app.image_task WHERE employee_id=102 AND stage_code=10
                   AND frozen_at IS NULL AND request_text IS NOT NULL)
       OR EXISTS (SELECT 1 FROM app.image_attempt)
    THEN RAISE EXCEPTION '停用未清理本地任务、影响他人或意外计费'; END IF;
END $$;
ROLLBACK;
\echo 'PASS v12 本地处理双账号隔离、租约、等尺寸归档、清理与质检，禁止切换执行方式、外发和占额'
