\set ON_ERROR_STOP on
-- 使用 postgres 连接 pilot，仅为装配样例和切换角色。业务断言全部由真实受限角色执行。
-- 同一 psql 会话先验证事务结束后的恢复，再在末尾回滚全部测试写入。
SET statement_timeout = '20s';
SET lock_timeout = '3s';
SET ROLE pilot_app;
BEGIN READ ONLY;
SELECT set_config('app.employee_id','101',true);
DO $$ BEGIN
    IF current_user <> 'pilot_app' OR app.employee_id() IS DISTINCT FROM 101
       OR EXISTS (SELECT 1 FROM app.asset WHERE employee_id <> 101)
    THEN RAISE EXCEPTION 'A 身份或可见范围不符'; END IF;
END $$;
COMMIT;
DO $$ BEGIN
    IF app.employee_id() IS NOT NULL OR EXISTS (SELECT 1 FROM app.asset)
    THEN RAISE EXCEPTION '提交后连接残留 A 身份'; END IF;
END $$;
BEGIN READ ONLY;
SELECT set_config('app.employee_id','102',true);
DO $$ BEGIN
    IF app.employee_id() IS DISTINCT FROM 102 OR EXISTS (SELECT 1 FROM app.asset WHERE employee_id <> 102)
    THEN RAISE EXCEPTION 'B 身份或可见范围不符'; END IF;
END $$;
ROLLBACK;
DO $$ BEGIN
    IF app.employee_id() IS NOT NULL OR EXISTS (SELECT 1 FROM app.asset)
    THEN RAISE EXCEPTION '回滚后连接残留 B 身份'; END IF;
END $$;
RESET ROLE;

BEGIN;
-- 保留专用测试编号，碰到既有数据立即停止。用同一条连接依次切换两名员工和无身份。
DO $$
DECLARE
    col record;
BEGIN
    IF EXISTS (SELECT 1 FROM app.asset WHERE asset_id IN (9000000812,9000000813,9000000814))
        OR EXISTS (SELECT 1 FROM app.employee_binding WHERE status_code <> 10)
    THEN RAISE EXCEPTION '样例编号被占用或账号未启用'; END IF;
    FOR col IN
        SELECT t.relname, a.attname, obj_description(t.oid,'pg_class') AS table_note,
               col_description(t.oid,a.attnum) AS note, a.attnotnull, a.atttypid, pg_get_expr(d.adbin,d.adrelid) AS default_expr
        FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE t.relnamespace = 'app'::regnamespace AND t.relkind = 'r'
          AND a.attnum > 0 AND NOT a.attisdropped
    LOOP
        IF COALESCE(btrim(col.table_note),'') = '' OR COALESCE(btrim(col.note),'') = ''
        THEN RAISE EXCEPTION '缺少表或列的注释 %.%', col.relname,col.attname; END IF;
        IF col.attname LIKE '%\_code' ESCAPE '\' THEN
            IF col.atttypid NOT IN ('smallint'::regtype,'integer'::regtype)
                OR col.attnotnull <> (col.attname NOT IN ('reason_code','result_code','failure_code','request_scope_code')
                    AND (col.relname,col.attname) NOT IN (('agent_step_event','tool_code'),('agent_step_event','delivery_reason_code')))
                OR col.default_expr IS DISTINCT FROM (CASE WHEN (col.relname,col.attname) IN
                    (('image_task','aspect_ratio_code'),('image_task','engine_code'),('image_quality','status_code'),('agent_lesson','status_code'))
                    THEN '10' ELSE NULL END)
                OR col.note !~ '[0-9]+='
            THEN RAISE EXCEPTION '枚举类型、空值、默认值或注释不符 %.%', col.relname,col.attname; END IF;
        END IF;
    END LOOP;
    BEGIN
        UPDATE app.employee_binding SET status_code=99 WHERE employee_id=101;
        RAISE EXCEPTION '非法状态被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE app.employee_binding SET status_code=NULL WHERE employee_id=101;
        RAISE EXCEPTION '必填状态允许空值';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
END $$;

SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF app.binding_active(1) THEN RAISE EXCEPTION '无身份取得授权'; END IF;
    BEGIN
        INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
        VALUES(101,9000000812,gen_random_uuid(),repeat('a',64),80,2,2);
        RAISE EXCEPTION '无身份写入未拒绝';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM app.audit(gen_random_uuid(),10,20,NULL,40101);
END $$;

SELECT set_config('app.employee_id','101',true);
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
VALUES (101,9000000812,gen_random_uuid(),repeat('a',64),80,2,2),
       (101,9000000813,gen_random_uuid(),repeat('a',64),80,2,2);
SELECT set_config('app.employee_id','102',true);
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
VALUES (102,9000000812,gen_random_uuid(),repeat('b',64),81,3,3),
       (102,9000000814,gen_random_uuid(),repeat('b',64),81,3,3);
DO $$
DECLARE
    subject bigint;
    binding_version integer;
BEGIN
    FOREACH subject IN ARRAY ARRAY[101,102] LOOP
        PERFORM set_config('app.employee_id',subject::text,true);
        SELECT auth_version INTO binding_version FROM app.employee_binding WHERE employee_id=subject;
        IF NOT app.binding_active(binding_version) OR app.binding_active(binding_version+1)
           OR app.binding_active(NULL)
        THEN RAISE EXCEPTION '有效版本或过期版本的授权校验不符'; END IF;
        IF (SELECT count(*) FROM app.asset WHERE asset_id IN (9000000812,9000000813,9000000814)) <> 2
           OR (SELECT sha256 FROM app.asset WHERE asset_id=9000000812)
              IS DISTINCT FROM repeat(CASE WHEN subject=101 THEN 'a' ELSE 'b' END,64)
           OR EXISTS (SELECT 1 FROM app.asset WHERE employee_id <> subject)
        THEN RAISE EXCEPTION '同号资源或跨员工查询不符'; END IF;
        BEGIN
            INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
            VALUES (203-subject,9000000815,gen_random_uuid(),repeat('c',64),82,2,2);
            RAISE EXCEPTION '跨员工插入未拒绝';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            UPDATE app.asset SET employee_id=203-subject WHERE asset_id=9000000812;
            RAISE EXCEPTION '越权改归属未拒绝';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
    BEGIN
        UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
        RAISE EXCEPTION '应用角色能停用账号';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        DELETE FROM app.audit_event;
        RAISE EXCEPTION '应用角色能删除审计';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM app.audit(gen_random_uuid(),50,99,NULL,NULL);
        RAISE EXCEPTION '非法审计结果被接受';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        PERFORM app.audit(gen_random_uuid(),50,10,'/private/path',NULL);
        RAISE EXCEPTION '审计可保存文件路径';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SELECT set_config('app.employee_id','',true);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.asset) THEN RAISE EXCEPTION '无身份能读取已知测试记录'; END IF;
END $$;

RESET ROLE;
DO $$ BEGIN
    BEGIN
        INSERT INTO app.asset_check(employee_id,asset_id,auth_version) VALUES (101,9000000814,1);
        RAISE EXCEPTION '跨员工复合外键未拒绝';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
UPDATE app.asset_check SET created_at='-infinity' WHERE asset_id=9000000812;

SET LOCAL ROLE pilot_worker;
DO $$
DECLARE
    binding record;
BEGIN
    IF app.check_next(1,gen_random_uuid()) THEN RAISE EXCEPTION '无身份领取任务'; END IF;
    BEGIN
        PERFORM app.binding_active(1);
        RAISE EXCEPTION '作业角色可在领取流程之外主动锁定员工';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM slot_code FROM app.employee_binding;
        RAISE EXCEPTION '作业角色可读取工作区代号';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM sha256 FROM app.asset;
        RAISE EXCEPTION '作业角色可直接读取素材';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    FOR binding IN SELECT employee_id, auth_version FROM app.employee_binding WHERE status_code=10 LOOP
        PERFORM set_config('app.employee_id',binding.employee_id::text,true);
        IF app.check_next(binding.auth_version+1,gen_random_uuid())
           OR NOT app.check_next(binding.auth_version,gen_random_uuid())
        THEN RAISE EXCEPTION '授权版本校验或合法作业领取失败'; END IF;
    END LOOP;
END $$;
RESET ROLE;
DO $$
DECLARE
    old_version integer;
    frozen timestamptz;
BEGIN
    IF (SELECT count(*) FROM app.asset_check j JOIN app.audit_event e
           ON e.request_id=j.execution_id AND e.employee_id=j.employee_id
           WHERE j.asset_id=9000000812 AND e.executor='pilot_worker'
             AND e.audit_action_code=50 AND e.audit_outcome_code=10) <> 2
    THEN RAISE EXCEPTION '作业执行或审计归属错误'; END IF;
    SELECT auth_version INTO old_version FROM app.employee_binding WHERE employee_id=101;
    PERFORM set_config('test.old_version',old_version::text,true);
    UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
    SELECT frozen_at INTO frozen FROM app.asset_check WHERE employee_id=101 AND asset_id=9000000813;
    IF frozen IS NULL THEN RAISE EXCEPTION '未冻结任务'; END IF;
    PERFORM set_config('test.frozen_at', frozen::text, true);
END $$;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','101',true);
DO $$ BEGIN
    IF app.binding_active((SELECT auth_version FROM app.employee_binding WHERE employee_id=101))
       OR EXISTS (SELECT 1 FROM app.asset)
    THEN RAISE EXCEPTION '停用员工仍有授权或能查看素材'; END IF;
END $$;
RESET ROLE;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id=101;
DO $$ BEGIN
    IF (SELECT auth_version FROM app.employee_binding WHERE employee_id=101) <> current_setting('test.old_version')::int + 2
       OR (SELECT frozen_at FROM app.asset_check WHERE employee_id=101 AND asset_id=9000000813)
            IS DISTINCT FROM current_setting('test.frozen_at')::timestamptz
    THEN RAISE EXCEPTION '重新启用未换版或解冻旧任务'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF app.binding_active(current_setting('test.old_version')::int)
       OR NOT app.binding_active(current_setting('test.old_version')::int + 2)
    THEN RAISE EXCEPTION '重新启用后旧授权恢复或新授权无法使用'; END IF;
END $$;
SET LOCAL ROLE pilot_worker;
SELECT set_config('app.employee_id','101',true);
DO $$ BEGIN
    IF app.check_next((SELECT auth_version FROM app.employee_binding WHERE employee_id=101),gen_random_uuid())
    THEN RAISE EXCEPTION '受限作业重新领取冻结任务'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.asset WHERE asset_id IN (9000000812,9000000813,9000000814))
       OR NULLIF(current_setting('app.employee_id',true),'') IS NOT NULL
    THEN RAISE EXCEPTION '样例记录或员工身份未清空'; END IF;
END $$;
\echo 'PASS RLS、事务复用、复合外键、枚举与注释、受限作业、冻结、审计及回滚'
