\set ON_ERROR_STOP on
-- 仅在空白隔离集群执行。两个员工使用相同任务号和素材号，摘要、结论各不相同。
BEGIN;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_task) OR EXISTS (SELECT 1 FROM app.asset)
       OR EXISTS (SELECT 1 FROM app.employee_binding WHERE status_code<>10 OR auth_version<>1)
    THEN RAISE EXCEPTION '多图与质检验证仅可在独立空库执行'; END IF;
END $$;
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
SELECT employee_id,n,gen_random_uuid(),repeat(md5(employee_id::text||':'||n::text),2),25,4,4
    FROM app.employee_binding CROSS JOIN generate_series(812,815) n;

SET LOCAL ROLE pilot_app;
DO $$ DECLARE
    subject bigint;
    key uuid:=md5('studio')::uuid;
    attempt uuid;
    execution uuid;
    other bigint;
    final_status integer;
BEGIN
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        other:=203-subject;
        attempt:=gen_random_uuid();
        execution:=gen_random_uuid();
        final_status:=CASE WHEN subject=101 THEN 30 ELSE 40 END;
        IF EXISTS (SELECT 1 FROM app.image_reference) OR EXISTS (SELECT 1 FROM app.image_quality)
        THEN RAISE EXCEPTION '切换账号后可读对方参考图或质检'; END IF;
        INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
            execution_mode_code,input_type_code,request_text,stage_code,reference_asset_id,reference_sha256,aspect_ratio_code)
        VALUES (subject,key,1,repeat('a',64),repeat('b',64),repeat('c',64),'gpt-image-2.6',
            10,20,'合成生图指令',10,812,repeat(md5(subject::text||':812'),2),120);
        BEGIN
            INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
                execution_mode_code,input_type_code,request_text,stage_code,aspect_ratio_code)
            VALUES (subject,gen_random_uuid(),1,repeat('a',64),repeat('e',64),repeat('c',64),'gpt-image-2.6',
                10,10,'不支持的比例',10,999);
            RAISE EXCEPTION '接受非法比例';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            INSERT INTO app.image_reference VALUES (other,key,2,813,repeat(md5(other::text||':813'),2));
            RAISE EXCEPTION '可为他人登记参考图';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.image_reference VALUES (subject,key,2,813,repeat(md5(other::text||':813'),2));
            RAISE EXCEPTION '同号异人摘要误通过';
        EXCEPTION WHEN foreign_key_violation THEN NULL; END;
        BEGIN
            INSERT INTO app.image_reference VALUES (subject,key,2,812,repeat(md5(subject::text||':812'),2));
            RAISE EXCEPTION '首图被重复登记';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            INSERT INTO app.image_reference VALUES (subject,key,3,814,repeat(md5(subject::text||':814'),2));
            RAISE EXCEPTION '允许跳过第二张图';
        EXCEPTION WHEN check_violation THEN NULL; END;
        INSERT INTO app.image_reference VALUES
            (subject,key,2,813,repeat(md5(subject::text||':813'),2)),
            (subject,key,3,814,repeat(md5(subject::text||':814'),2));
        IF (SELECT array_agg(asset_id ORDER BY position_no) FROM app.image_reference)
            IS DISTINCT FROM ARRAY[813,814]::bigint[]
        THEN RAISE EXCEPTION '附加参考图顺序或隔离错误'; END IF;
        BEGIN
            UPDATE app.image_reference SET asset_id=815;
            RAISE EXCEPTION '允许替换参考图';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.image_quality(employee_id,task_id) VALUES (other,key);
            RAISE EXCEPTION '可为他人登记质检';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            INSERT INTO app.image_quality(employee_id,task_id,criteria) VALUES (subject,key,repeat('测',1001));
            RAISE EXCEPTION '接受超长要求';
        EXCEPTION WHEN check_violation THEN NULL; END;
        INSERT INTO app.image_quality(employee_id,task_id,criteria) VALUES (subject,key,'合成要求');
        BEGIN
            UPDATE app.image_quality SET status_code=20;
            RAISE EXCEPTION '尚未归档已开始质检';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_task SET archive_recovery_count=1;
            RAISE EXCEPTION '未到归档阶段可登记恢复';
        EXCEPTION WHEN check_violation THEN NULL; END;

        UPDATE app.image_task SET execution_id=execution,lease_until=clock_timestamp()+interval '30 seconds';
        IF app.reserve_image(key,execution,attempt,'account-v1','mock',repeat('c',64),'[]')<>200
        THEN RAISE EXCEPTION '模拟占用失败'; END IF;
        UPDATE app.image_task SET stage_code=30,result_code=30;
        INSERT INTO app.image_evidence(employee_id,attempt_id,provider_task_id,receipt_digest)
            VALUES (subject,attempt,subject::text,repeat('c',64));
        UPDATE app.image_attempt SET provider_task_id=subject::text;
        UPDATE app.image_task SET result_code=NULL;
        UPDATE app.image_task SET stage_code=40;
        BEGIN
            UPDATE app.image_task SET archive_recovery_count=2;
            RAISE EXCEPTION '归档恢复次数可跳写';
        EXCEPTION WHEN check_violation THEN NULL; END;
        FOR i IN 1..3 LOOP
            UPDATE app.image_task SET archive_recovery_count=archive_recovery_count+1;
        END LOOP;
        BEGIN
            UPDATE app.image_task SET archive_recovery_count=archive_recovery_count+1;
            RAISE EXCEPTION '归档恢复超过三次';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.image_task SET stage_code=50,result_code=10,output_asset_id=815;
        UPDATE app.image_quality SET status_code=20 WHERE status_code=10;
        IF NOT FOUND THEN RAISE EXCEPTION '成功归档后无法领取质检'; END IF;
        BEGIN
            UPDATE app.image_quality SET status_code=20;
            RAISE EXCEPTION '重复领取质检';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
            UPDATE app.image_quality SET status_code=final_status,summary=repeat('测',301);
            RAISE EXCEPTION '允许过长结论';
        EXCEPTION WHEN check_violation THEN NULL; END;
        UPDATE app.image_quality SET status_code=final_status,summary=subject::text;
        IF (SELECT count(*) FROM app.image_quality)<>1 OR NOT EXISTS (SELECT 1 FROM app.image_quality
            WHERE status_code=final_status AND summary=subject::text AND criteria IS NULL AND updated_at>=created_at)
        THEN RAISE EXCEPTION '质检结果或隔离错误'; END IF;
        UPDATE app.image_quality SET status_code=50 WHERE employee_id=other;
        IF FOUND THEN RAISE EXCEPTION '可改写另一账号质检'; END IF;
        BEGIN
            UPDATE app.image_quality SET status_code=20,summary=NULL;
            RAISE EXCEPTION '已完成质检可重新领取';
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    PERFORM set_config('app.employee_id','',true);
    IF EXISTS (SELECT 1 FROM app.image_reference) OR EXISTS (SELECT 1 FROM app.image_quality)
    THEN RAISE EXCEPTION '无身份可读参考图或质检'; END IF;
END $$;

-- 真实模式仅检查数据登记与失败收尾，不调用模型或服务商。
SET LOCAL app.employee_id='101';
INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,
    execution_mode_code,input_type_code,request_text,stage_code,request_scope_code)
SELECT 101,md5(n::text)::uuid,1,repeat('a',64),repeat(n::text,64),repeat('c',64),'gpt-image-2.6',
    20,10,'失败和撤权',10,20 FROM generate_series(1,2) n;
INSERT INTO app.image_quality(employee_id,task_id,criteria)
    SELECT employee_id,task_id,'临时要求' FROM app.image_task WHERE stage_code=10;
UPDATE app.image_task SET execution_id=task_id,lease_until=clock_timestamp()+interval '30 seconds'
    WHERE task_id=md5('1')::uuid;
UPDATE app.image_task SET stage_code=50,result_code=20,failure_code=50001 WHERE task_id=md5('1')::uuid;
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_quality WHERE status_code=50 AND criteria IS NULL)<>1
       OR (SELECT count(*) FROM app.image_quality WHERE status_code=10 AND criteria IS NOT NULL)<>1
    THEN RAISE EXCEPTION '失败未及时清理或影响其他任务'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
SET LOCAL app.reconcile='1';
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_reference) OR EXISTS (SELECT 1 FROM app.image_quality)
    THEN RAISE EXCEPTION '撤权后仍能读取附加素材或质检'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF (SELECT count(*) FROM app.image_quality WHERE employee_id=101 AND status_code=50 AND criteria IS NULL)<>2
       OR (SELECT count(*) FROM app.image_quality WHERE status_code IN (30,40) AND summary=employee_id::text)<>2
    THEN RAISE EXCEPTION '撤权清理未完成或误改已完成结论'; END IF;
END $$;
ROLLBACK;
\echo 'PASS v11 双账号同号素材、顺序与摘要、质检状态和结论隔离、失败撤权清理、归档恢复上限'
