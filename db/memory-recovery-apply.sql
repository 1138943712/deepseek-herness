-- 隔离库离线恢复专用。先核对最新授权，再执行本文件。清单缺失或来源不可信时保持停用。
-- psql -X -q -U postgres -d pilot_recovery -v expected_sha256="$sha" -f ... < latest.json
-- SHA-256 来自最新可信清单的独立记录，不可从待恢复的旧备份自行计算。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL timezone = 'UTC';
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
DO $$
BEGIN
    IF current_database() <> 'pilot_recovery' OR current_user <> 'postgres'
       OR current_setting('server_version_num')::int / 10000 <> 18
       OR EXISTS (SELECT 1 FROM pg_stat_activity
                  WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend')
    THEN RAISE EXCEPTION '仅允许隔离的 PostgreSQL 18 恢复库，且必须暂停业务连接'; END IF;
END $$;
LOCK TABLE app.employee_binding, app.memory_event, app.memory_version, app.memory_withdrawal,
    app.memory_use, app.memory_review, app.memory_evidence IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE memory_checkpoint (payload text NOT NULL) ON COMMIT DROP;
COMMENT ON TABLE memory_checkpoint IS '仅当前恢复事务读取的防复活清单。';
COMMENT ON COLUMN memory_checkpoint.payload IS '一行 JSON，仅含版本、撤回及防重标识。';
\copy pg_temp.memory_checkpoint(payload) FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')
SELECT set_config('pilot.memory_checkpoint_sha256', :'expected_sha256', true) AS expected \gset
DO $$
DECLARE
    raw text;
    doc jsonb;
    expected integer;
    affected integer;
    cancelled integer;
BEGIN
    SELECT payload INTO STRICT raw FROM pg_temp.memory_checkpoint;
    IF encode(sha256(convert_to(raw || chr(10), 'UTF8')), 'hex')
       IS DISTINCT FROM current_setting('pilot.memory_checkpoint_sha256') THEN
        RAISE EXCEPTION '记忆清单摘要不一致';
    END IF;
    doc := raw::jsonb;
    IF doc->'format' IS DISTINCT FROM '1'::jsonb
       OR jsonb_typeof(doc->'events') IS DISTINCT FROM 'array'
       OR jsonb_typeof(doc->'versions') IS DISTINCT FROM 'array'
       OR jsonb_typeof(doc->'withdrawals') IS DISTINCT FROM 'array'
       OR doc->'migrations' IS DISTINCT FROM
          (SELECT jsonb_agg(to_jsonb(m) ORDER BY version_no) FROM app.schema_migration m)
       OR (SELECT count(*) FROM app.employee_binding) <> 2
       OR doc->'bindings' IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(b) ORDER BY employee_id) FROM (
           SELECT employee_id, slot_code, auth_version, status_code, disabled_at FROM app.employee_binding
       ) b)
    THEN RAISE EXCEPTION '清单格式、迁移来源或员工绑定不一致'; END IF;

    -- 初版仅处理两位员工。先核对旧库的永久收据是可信集合的子集，再补备份后的去重键。
    IF EXISTS (SELECT employee_id,event_key,session_key,created_at FROM app.memory_event
               EXCEPT SELECT employee_id,event_key,session_key,created_at
               FROM jsonb_populate_recordset(NULL::app.memory_event,doc->'events'))
       OR EXISTS (SELECT employee_id,event_key,memory_id,version_no,withdrawn_at FROM app.memory_withdrawal
               EXCEPT SELECT employee_id,event_key,memory_id,version_no,withdrawn_at
               FROM jsonb_populate_recordset(NULL::app.memory_withdrawal,doc->'withdrawals'))
    THEN RAISE EXCEPTION '防重或撤回记录有缺失，保持停用'; END IF;
    INSERT INTO app.memory_event(employee_id,event_key,session_key,created_at)
        SELECT employee_id,event_key,session_key,created_at
        FROM jsonb_populate_recordset(NULL::app.memory_event,doc->'events')
        ON CONFLICT (employee_id,event_key) DO NOTHING;
    INSERT INTO app.memory_withdrawal(employee_id,event_key,memory_id,version_no,withdrawn_at)
        SELECT employee_id,event_key,memory_id,version_no,withdrawn_at
        FROM jsonb_populate_recordset(NULL::app.memory_withdrawal,doc->'withdrawals')
        ON CONFLICT (employee_id,event_key,memory_id) DO NOTHING;

    -- 旧库中的依据必须仍对应一个已知版本，或有逐员工、逐项、逐历史版本的明确撤回。
    IF EXISTS (
        SELECT 1 FROM app.memory_evidence e
        LEFT JOIN jsonb_populate_recordset(NULL::app.memory_version,doc->'versions') v
            USING(employee_id,memory_id,version_no)
        LEFT JOIN app.memory_withdrawal w
            ON (e.employee_id,e.event_key,e.memory_id,e.version_no) =
               (w.employee_id,w.event_key,w.memory_id,w.version_no)
        WHERE (v.memory_id IS NULL) = (w.memory_id IS NULL)
    ) THEN RAISE EXCEPTION '版本与撤回证据冲突，保持停用'; END IF;

    -- 不能从旧候选重提取，取消旧的待处理(10)和处理中(20)任务，清空载荷，保留用量。
    UPDATE app.memory_review SET status_code=60, payload=NULL, lease_until=NULL
        WHERE status_code IN (10,20);
    GET DIAGNOSTICS cancelled = ROW_COUNT;
    -- 删除已撤回规则的全部历史版本，包括手工编辑产生的无新依据版本。
    -- 级联清理调用记录与依据。原有触发器清空共享摘录，保留同句的其他有效规则。
    SELECT count(*) INTO expected FROM app.memory_version v
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::app.memory_version,doc->'versions') n
            WHERE (n.employee_id,n.memory_id,n.version_no)=(v.employee_id,v.memory_id,v.version_no));
    DELETE FROM app.memory_version v
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::app.memory_version,doc->'versions') n
            WHERE (n.employee_id,n.memory_id,n.version_no)=(v.employee_id,v.memory_id,v.version_no));
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> expected THEN RAISE EXCEPTION '清理行数与预检不一致'; END IF;
    -- 新版正文不在清单内。旧版已被替代或状态改变时保守转历史(40)，绝不恢复旧版生效。
    UPDATE app.memory_version v SET status_code=40
        FROM jsonb_populate_recordset(NULL::app.memory_version,doc->'versions') n
        WHERE (n.employee_id,n.memory_id,n.version_no)=(v.employee_id,v.memory_id,v.version_no)
          AND n.status_code IS DISTINCT FROM v.status_code AND v.status_code<>40;
    PERFORM app.prune_memory();
    -- 90 为运维变更，10 为成功。与恢复清理一并提交，不携带记忆正文。
    INSERT INTO app.audit_event(request_id,employee_id,executor,audit_action_code,audit_outcome_code,object_id,auth_version)
        SELECT gen_random_uuid(),employee_id,current_user,90,10,employee_id::text,auth_version
        FROM app.employee_binding;
    RAISE NOTICE '已清理 % 个旧版本，取消 % 项旧整理任务', affected, cancelled;
END $$;
COMMIT;
