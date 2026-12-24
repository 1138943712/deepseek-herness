\set ON_ERROR_STOP on
-- 只在独立测试集群中验证整理状态，不发起模型请求。所有样例均回滚。
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_review) OR EXISTS (SELECT 1 FROM app.employee_binding WHERE status_code<>10)
    THEN RAISE EXCEPTION '需要整理任务为空且两名员工启用的测试集群'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
INSERT INTO app.memory_review(employee_id,event_key,session_key,auth_version,status_code,payload,model_id,template_version)
SELECT employee_id, repeat(k,64),repeat('a',64),auth_version,10,'[{"topicCode":10}]'::jsonb,'test-review',1
FROM app.employee_binding CROSS JOIN unnest(ARRAY['1','2','3','4','5','6']) AS k WHERE employee_id=101;
DO $$
DECLARE
    bad jsonb;
    terminal smallint;
BEGIN
    FOREACH bad IN ARRAY ARRAY[NULL::jsonb,'null','[]','{}','[1]','[{}]','[{"k":1},null]',
                               (SELECT jsonb_agg(jsonb_build_object('n',n)) FROM generate_series(1,17) n)]
    LOOP
        BEGIN
            UPDATE app.memory_review SET payload=bad WHERE event_key=repeat('1',64);
            RAISE EXCEPTION '非法候选载荷被接受';
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    BEGIN
        UPDATE app.memory_review SET attempts=4;
        RAISE EXCEPTION '第四次尝试被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE app.memory_review SET status_code=20;
        RAISE EXCEPTION '处理状态缺少租约';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE app.memory_review SET lease_until=clock_timestamp();
        RAISE EXCEPTION '待处理状态接受了租约';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE app.memory_review SET auth_version=auth_version+1;
        RAISE EXCEPTION '应用可改登记授权版本';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    FOREACH terminal IN ARRAY ARRAY[30,40,50,60] LOOP
        BEGIN
            UPDATE app.memory_review SET status_code=terminal WHERE event_key=repeat('1',64);
            RAISE EXCEPTION '终态保留了候选';
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    BEGIN
        UPDATE app.memory_review SET status_code=99,payload=NULL;
        RAISE EXCEPTION '非法状态可写';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;

UPDATE app.memory_review SET status_code=20, attempts=1, lease_until=clock_timestamp()+interval '30 seconds'
WHERE event_key IN (repeat('1',64),repeat('2',64));
INSERT INTO app.memory_usage(employee_id,event_key,attempt_no) VALUES (101,repeat('1',64),1),(101,repeat('2',64),1);
UPDATE app.memory_usage SET input_tokens=100,output_tokens=5,cost=0 WHERE event_key=repeat('1',64);
UPDATE app.memory_review SET status_code=30,payload=NULL,lease_until=NULL WHERE event_key=repeat('1',64);
UPDATE app.memory_review SET status_code=40,payload=NULL WHERE event_key=repeat('4',64);
UPDATE app.memory_review SET status_code=50,payload=NULL,attempts=3 WHERE event_key=repeat('5',64);
UPDATE app.memory_review SET status_code=60,payload=NULL WHERE event_key=repeat('6',64);
DO $$ BEGIN
    BEGIN
        UPDATE app.memory_review SET status_code=10,payload='[{"topicCode":10}]' WHERE event_key=repeat('1',64);
        RAISE EXCEPTION '终态重新开始';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE app.memory_review SET attempts=0 WHERE event_key=repeat('2',64);
        RAISE EXCEPTION '尝试次数可以回退';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_usage(employee_id,event_key,attempt_no) VALUES(101,repeat('1',64),1);
        RAISE EXCEPTION '同一尝试重复计量';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        UPDATE app.memory_usage SET cost=-1;
        RAISE EXCEPTION '负费用被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    IF NOT EXISTS (SELECT 1 FROM app.memory_usage WHERE input_tokens=100 AND output_tokens=5 AND cost=0)
       OR NOT EXISTS (SELECT 1 FROM app.memory_usage WHERE input_tokens IS NULL AND output_tokens IS NULL AND cost IS NULL)
    THEN RAISE EXCEPTION '未返回用量与真实零值混淆'; END IF;
END $$;

SELECT set_config('app.employee_id','102',true);
INSERT INTO app.memory_review(employee_id,event_key,session_key,auth_version,status_code,payload,model_id,template_version)
SELECT employee_id,repeat('1',64),repeat('b',64),auth_version,10,'[{"topicCode":20}]'::jsonb,'test-review',1
FROM app.employee_binding WHERE employee_id=102;
DO $$ BEGIN
    IF (SELECT count(*) FROM app.memory_review) <> 1 OR EXISTS (SELECT 1 FROM app.memory_usage)
    THEN RAISE EXCEPTION 'B 可见 A 的任务或用量'; END IF;
    UPDATE app.memory_review SET status_code=60,payload=NULL WHERE employee_id=101;
    IF FOUND THEN RAISE EXCEPTION 'B 可变更 A 的任务'; END IF;
    BEGIN
        INSERT INTO app.memory_usage(employee_id,event_key,attempt_no) VALUES (102,repeat('2',64),1);
        RAISE EXCEPTION 'B 用量关联 A 的任务';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_usage(employee_id,event_key,attempt_no) VALUES (101,repeat('2',64),2);
        RAISE EXCEPTION 'B 可写 A 的用量';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('app.employee_id','',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_review) OR EXISTS (SELECT 1 FROM app.memory_usage)
    THEN RAISE EXCEPTION '无身份读取了整理内容'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_review WHERE employee_id=101 AND (payload IS NOT NULL OR lease_until IS NOT NULL))
       OR (SELECT count(*) FROM app.memory_review WHERE employee_id=101 AND status_code=60) <> 3
       OR (SELECT count(*) FROM app.memory_usage WHERE employee_id=101) <> 2
       OR NOT EXISTS (SELECT 1 FROM app.memory_review WHERE employee_id=102 AND status_code=10 AND payload IS NOT NULL)
    THEN RAISE EXCEPTION '停用未取消、误删回执或影响另一员工'; END IF;
END $$;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id=101;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_review WHERE payload IS NOT NULL OR status_code IN (10,20))
    THEN RAISE EXCEPTION '重新启用后恢复旧任务'; END IF;
    BEGIN
        INSERT INTO app.memory_review(employee_id,event_key,session_key,auth_version,status_code,payload,model_id,template_version)
        SELECT employee_id, repeat('7',64),repeat('a',64),auth_version-2,10,'[{"topicCode":10}]'::jsonb,'test-review',1
        FROM app.employee_binding WHERE employee_id=101;
        RAISE EXCEPTION '过期授权登记成功';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
\echo 'PASS 整理状态、候选清理、次数和用量、撤销授权及员工隔离'
