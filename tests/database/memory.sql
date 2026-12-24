\set ON_ERROR_STOP on
-- 合成样例只在隔离测试库执行，不访问个人对话。任何失败都会结束 psql 连接并回滚。
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_event) OR EXISTS (SELECT 1 FROM app.memory_version)
       OR EXISTS (SELECT 1 FROM app.employee_binding WHERE status_code<>10)
    THEN RAISE EXCEPTION '请使用记忆为空、两个试点账号启用的独立测试库'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
INSERT INTO app.memory_event(employee_id,event_key,session_key)
SELECT 101,repeat(k,64),repeat('a',64) FROM unnest(ARRAY['1','2','3','4','5']) AS k;
INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
VALUES (101,812,1,40,20,110,'A 历史背景',2), (101,812,2,20,20,110,'A 生效背景',2),
       (101,812,3,10,20,110,'A 候选背景',1), (101,813,1,20,10,10,'A 清单',2);
INSERT INTO app.memory_evidence(employee_id,event_key,memory_id,version_no,basis_key,excerpt)
VALUES (101,repeat('1',64),812,1,repeat('a',64),'历史摘录'),
       (101,repeat('2',64),812,2,repeat('a',64),'共享摘录'),
       (101,repeat('2',64),813,1,repeat('a',64),'共享摘录'),
       (101,repeat('3',64),812,2,repeat('a',64),'同一依据再次出现');
INSERT INTO app.memory_use(employee_id,event_key,memory_id,version_no,template_version)
VALUES (101,repeat('4',64),812,2,1),(101,repeat('4',64),813,1,1);
SELECT app.audit(gen_random_uuid(),40,10,'812',NULL);
DO $$ BEGIN
    BEGIN
        INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES (101,repeat('1',64),repeat('b',64));
        RAISE EXCEPTION '事件重放未被阻止';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
        VALUES (101,812,4,20,20,120,'同号重复生效',1);
        RAISE EXCEPTION '同一编号多个生效版本';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
        VALUES (101,819,1,10,20,110,'同场景重复候选',1);
        RAISE EXCEPTION '同场景重复观察';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
        VALUES (101,819,1,20,10,110,'类型与主题不符',1);
        RAISE EXCEPTION '无效类型和主题';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE app.memory_version SET status_code=99 WHERE memory_id=813;
        RAISE EXCEPTION '非法状态写入';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        PERFORM app.prune_memory();
        RAISE EXCEPTION '应用角色可执行保留期清理';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SELECT set_config('app.employee_id','102',true);
INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES (102,repeat('1',64),repeat('b',64));
INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
VALUES (102,812,1,20,20,110,'B 生效背景',2),(102,814,1,20,30,210,'B 刻度',2);
INSERT INTO app.memory_evidence(employee_id,event_key,memory_id,version_no,basis_key,excerpt)
VALUES (102,repeat('1',64),812,1,repeat('b',64),'B 背景摘录');
DO $$ BEGIN
    IF (SELECT rule_text FROM app.memory_version WHERE memory_id=812) IS DISTINCT FROM 'B 生效背景'
       OR EXISTS (SELECT 1 FROM app.memory_use)
       OR (SELECT count(*) FROM app.memory_evidence) <> 1
       OR (SELECT count(*) FROM app.memory_event) <> 1
    THEN RAISE EXCEPTION 'B 可见范围错误'; END IF;
    DELETE FROM app.memory_version WHERE memory_id=813;
    IF FOUND THEN RAISE EXCEPTION '删除了 A 的记忆'; END IF;
    UPDATE app.memory_version SET status_code=30 WHERE employee_id=101 AND memory_id=812;
    IF FOUND THEN RAISE EXCEPTION '更新了 A 的记忆'; END IF;
    BEGIN
        INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES(101,repeat('8',64),repeat('a',64));
        RAISE EXCEPTION '跨员工插入收据';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_evidence(employee_id,event_key,memory_id,version_no,basis_key)
        VALUES (102,repeat('1',64),813,1,repeat('b',64));
        RAISE EXCEPTION '跨员工版本外键未生效';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_use(employee_id,event_key,memory_id,version_no,template_version)
        VALUES (102,repeat('2',64),812,1,1);
        RAISE EXCEPTION '跨员工事件外键未生效';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;

SELECT set_config('app.employee_id','101',true);
DELETE FROM app.memory_version WHERE employee_id=101 AND memory_id=812;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_version WHERE memory_id=812)
       OR EXISTS (SELECT 1 FROM app.memory_evidence WHERE memory_id=812 OR excerpt IS NOT NULL)
       OR EXISTS (SELECT 1 FROM app.memory_use WHERE memory_id=812)
       OR (SELECT count(*) FROM app.memory_withdrawal WHERE memory_id=812) <> 3
       OR (SELECT count(*) FROM app.memory_event) <> 5
       OR NOT EXISTS (SELECT 1 FROM app.memory_evidence WHERE memory_id=813)
       OR NOT EXISTS (SELECT 1 FROM app.memory_use WHERE memory_id=813)
       OR NOT EXISTS (SELECT 1 FROM app.memory_version WHERE memory_id=813 AND status_code=20)
    THEN RAISE EXCEPTION '遗忘清理不完整或误删同一事件的其他偏好'; END IF;
    BEGIN
        DELETE FROM app.memory_withdrawal;
        RAISE EXCEPTION '可修改撤回记录';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        DELETE FROM app.memory_event;
        RAISE EXCEPTION '可清除永久去重收据';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
        VALUES (101,812,1,20,20,110,'重新导入的旧依据',2);
        INSERT INTO app.memory_evidence(employee_id,event_key,memory_id,version_no,basis_key)
        VALUES (101,repeat('1',64),812,1,repeat('b',64));
        RAISE EXCEPTION '撤回的依据被重新登记';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SELECT set_config('app.employee_id','102',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_withdrawal)
       OR NOT EXISTS (SELECT 1 FROM app.memory_evidence WHERE memory_id=812 AND excerpt='B 背景摘录')
    THEN RAISE EXCEPTION '删除 A 影响 B 的同号规则'; END IF;
END $$;
SELECT set_config('app.employee_id','',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_event) OR EXISTS (SELECT 1 FROM app.memory_version)
       OR EXISTS (SELECT 1 FROM app.memory_evidence) OR EXISTS (SELECT 1 FROM app.memory_use)
       OR EXISTS (SELECT 1 FROM app.memory_withdrawal)
    THEN RAISE EXCEPTION '无身份能看到记忆'; END IF;
END $$;

-- 用历史时间校验保留期。过期摘录、过期观察、未过期观察、老生效规则分别核对。
RESET ROLE;
UPDATE app.memory_evidence SET created_at=clock_timestamp()-interval '31 days' WHERE employee_id=102;
UPDATE app.memory_version SET confirmed_at=clock_timestamp()-interval '365 days' WHERE status_code=20;
INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count,confirmed_at)
VALUES (101,815,1,10,10,20,'过期观察',1,clock_timestamp()-interval '31 days'),
       (101,816,1,10,10,30,'仍在观察',1,clock_timestamp()-interval '29 days');
SET LOCAL ROLE pilot_worker;
DO $$ BEGIN
    BEGIN
        PERFORM rule_text FROM app.memory_version;
        RAISE EXCEPTION '作业可读取记忆正文';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM app.prune_employee_memory(101,clock_timestamp()-interval '9 days');
        RAISE EXCEPTION '作业可自行决定清理员工和日期';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    IF app.prune_memory() <> 2 THEN RAISE EXCEPTION '保留期处理计数错误'; END IF;
    IF app.prune_memory() <> 0 THEN RAISE EXCEPTION '清理不可重入'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_version WHERE memory_id=815)
       OR NOT EXISTS (SELECT 1 FROM app.memory_version WHERE memory_id=816)
       OR (SELECT count(*) FROM app.memory_version WHERE status_code=20) <> 3
       OR NOT EXISTS (SELECT 1 FROM app.memory_evidence WHERE employee_id=102 AND excerpt IS NULL)
    THEN RAISE EXCEPTION '30 天清理错误'; END IF;
END $$;

UPDATE app.employee_binding SET status_code=20 WHERE employee_id IN (101,102);
UPDATE app.employee_binding SET disabled_at=clock_timestamp()-interval '6 days' WHERE employee_id=101;
UPDATE app.employee_binding SET disabled_at=clock_timestamp()-interval '8 days' WHERE employee_id=102;
SET LOCAL ROLE pilot_worker;
DO $$ BEGIN
    IF app.prune_memory() <> 2 THEN RAISE EXCEPTION '停用七天清理数量错误'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
    IF (SELECT count(*) FROM app.memory_version WHERE employee_id=101) <> 2
       OR EXISTS (SELECT 1 FROM app.memory_version WHERE employee_id=102)
    THEN RAISE EXCEPTION '停用清理影响了另一员工'; END IF;
END $$;
UPDATE app.employee_binding SET disabled_at=clock_timestamp()-interval '8 days' WHERE employee_id=101;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id IN (101,102);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.memory_version) OR EXISTS (SELECT 1 FROM app.memory_use)
       OR EXISTS (SELECT 1 FROM app.memory_evidence) OR EXISTS (SELECT 1 FROM app.employee_binding WHERE disabled_at IS NOT NULL)
       OR (SELECT count(*) FROM app.memory_event) <> 6 OR (SELECT count(*) FROM app.memory_withdrawal) <> 5
       OR NOT EXISTS (SELECT 1 FROM app.audit_event WHERE executor='pilot_worker' AND audit_action_code=40)
    THEN RAISE EXCEPTION '恢复授权前未完成超期清理，或有收据、撤回、审计丢失'; END IF;
END $$;
ROLLBACK;
\echo 'PASS 员工记忆隔离、撤回、组合唯一性、过期与重新启用清理'
