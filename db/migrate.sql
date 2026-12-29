\set ON_ERROR_STOP on
\set ECHO none
-- 使用 PostgreSQL 18 的 psql -X -d pilot -U postgres -f /opt/pilot/db/migrate.sql。
-- 凭据仅由 psql 客户端从只读挂载读取，禁止把它们放到命令行或生成文件中。
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL password_encryption = 'scram-sha-256';
SELECT pg_advisory_xact_lock(746218, 1);

DO $$
BEGIN
    IF current_database() <> 'pilot' OR current_setting('server_version_num')::int / 10000 <> 18 THEN
        RAISE EXCEPTION '仅支持指定的 PostgreSQL 18 pilot 数据库';
    END IF;
END $$;

SELECT to_regclass('app.schema_migration') IS NULL AS install \gset
\if :install
    -- 存在同名角色或模式时失败回滚，不接管未受本迁移管理的对象。
    CREATE ROLE pilot_owner NOLOGIN;
    CREATE ROLE pilot_app LOGIN;
    CREATE ROLE pilot_worker LOGIN;
    CREATE SCHEMA app AUTHORIZATION pilot_owner;
    REVOKE TEMPORARY ON DATABASE pilot FROM PUBLIC;
    SET LOCAL ROLE pilot_owner;
    \ir migrations/001-isolation.sql
    RESET ROLE;
\endif

-- 每次启动都检查实际对象和角色，已有绑定状态、授权版本和业务数据不被重置。
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no NOT IN (1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=27)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=26))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=26)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=25))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=25)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=24))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=24)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=23))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=23)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=22))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=22)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=21))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=21)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=20))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=20)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=19))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=19)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=18))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=18)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=17))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=17)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=16))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=16)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=15))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=15)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=14))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=14)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=13))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=13)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=12))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=12)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=11))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=11)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=10))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=10)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=9))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=9)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=8))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=8)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=7))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=7)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=6))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=6)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=5))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=5)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=4))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=4)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=3))
       OR (EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=3)
           AND NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=2))
       OR NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no = 1)
       OR (SELECT count(*) FROM app.employee_binding
           WHERE (employee_id, slot_code) IN ((101, 10), (102, 20))) <> 2
       OR (SELECT count(*) FROM pg_roles
           WHERE rolname IN ('pilot_owner','pilot_app','pilot_worker')
             AND rolcanlogin = (rolname <> 'pilot_owner')
             AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) <> 3
       OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
                  WHERE r.rolname IN ('pilot_app','pilot_worker','pilot_owner'))
       OR (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'app' AND c.relname IN ('asset','asset_check','audit_event')
             AND c.relowner = 'pilot_owner'::regrole AND c.relrowsecurity) <> 3
       OR has_table_privilege('pilot_worker','app.asset','SELECT')
       OR has_table_privilege('pilot_app','app.audit_event','SELECT,UPDATE,DELETE,TRUNCATE')
       OR NOT has_function_privilege('pilot_app','app.binding_active(integer)','EXECUTE')
       OR NOT has_function_privilege('pilot_worker','app.check_next(integer,uuid)','EXECUTE')
    THEN RAISE EXCEPTION '迁移版本、对象或授权不匹配，请核查后再启动';
    END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=2) AS add_memory \gset
\if :add_memory
    SET LOCAL ROLE pilot_owner;
    \ir migrations/002-memory.sql
    RESET ROLE;
\endif
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=2)
       OR (SELECT count(*) FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid
           WHERE c.relnamespace='app'::regnamespace AND c.relowner='pilot_owner'::regrole
           AND c.relname IN ('memory_event','memory_version','memory_evidence','memory_use','memory_withdrawal')
           AND c.relrowsecurity AND p.polname='memory_owner' AND p.polqual IS NOT NULL
           AND p.polwithcheck IS NOT NULL AND 'pilot_app'::regrole=ANY(p.polroles)) <> 5
       OR has_table_privilege('pilot_worker','app.memory_version','SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('pilot_app','app.memory_event','UPDATE,DELETE,TRUNCATE')
       OR has_table_privilege('pilot_app','app.memory_withdrawal','UPDATE,DELETE,TRUNCATE')
       OR has_function_privilege('pilot_app','app.prune_memory()','EXECUTE')
       OR NOT has_function_privilege('pilot_worker','app.prune_memory()','EXECUTE')
       OR has_function_privilege('pilot_worker','app.prune_employee_memory(bigint,timestamptz)','EXECUTE')
    THEN RAISE EXCEPTION '记忆表、隔离策略或清理权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=3) AS add_review \gset
\if :add_review
    SET LOCAL ROLE pilot_owner;
    \ir migrations/003-review.sql
    RESET ROLE;
\endif
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=3)
       OR (SELECT count(*) FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid
           WHERE c.relnamespace='app'::regnamespace AND c.relowner='pilot_owner'::regrole
           AND c.relname IN ('memory_review','memory_usage')
           AND c.relrowsecurity AND p.polname='memory_owner' AND p.polqual IS NOT NULL
           AND p.polwithcheck IS NOT NULL AND 'pilot_app'::regrole=ANY(p.polroles)) <> 2
       OR has_table_privilege('pilot_worker','app.memory_review','SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('pilot_worker','app.memory_usage','SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('pilot_app','app.memory_review','DELETE,TRUNCATE')
       OR has_table_privilege('pilot_app','app.memory_usage','DELETE,TRUNCATE')
       OR has_column_privilege('pilot_app','app.memory_review','auth_version','UPDATE')
       OR NOT has_column_privilege('pilot_app','app.memory_review','payload','UPDATE')
       OR NOT has_column_privilege('pilot_app','app.memory_usage','cost','UPDATE')
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app.employee_binding'::regclass
                      AND tgname='employee_binding_cancel_reviews' AND tgenabled IN ('A','O'))
    THEN RAISE EXCEPTION '整理任务、用量或停用清理权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=4) AS add_image \gset
\if :add_image
    SET LOCAL ROLE pilot_owner;
    \ir migrations/004-image.sql
    RESET ROLE;
\endif
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=4)
       OR (SELECT count(*) FROM pg_class c LEFT JOIN pg_policy p ON p.polrelid=c.oid
           WHERE c.relnamespace='app'::regnamespace AND c.relowner='pilot_owner'::regrole
             AND c.relname IN ('image_task','image_attempt','image_quota','image_evidence') AND c.relrowsecurity
             AND ((c.relname='image_quota' AND p.oid IS NULL) OR
                  (p.polname='image_owner' AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL
                  AND 'pilot_app'::regrole=ANY(p.polroles)))) <> 4
       OR has_table_privilege('pilot_worker','app.image_task','SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('pilot_app','app.image_quota','SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('pilot_app','app.image_attempt','INSERT,DELETE,TRUNCATE')
       OR has_table_privilege('pilot_app','app.image_evidence','UPDATE,DELETE,TRUNCATE')
       OR has_column_privilege('pilot_app','app.image_task','execution_mode_code','UPDATE')
       OR NOT has_column_privilege('pilot_app','app.image_task','stage_code','UPDATE')
       OR NOT has_function_privilege('pilot_app','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
       OR has_function_privilege('pilot_worker','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app.employee_binding'::regclass
           AND tgname='employee_binding_freeze_images' AND tgenabled IN ('A','O'))
       OR NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='app.ux_image_attempt_slot'::regclass
           AND indisunique AND indisvalid)
    THEN RAISE EXCEPTION '生图表、隔离、授权或名额保护不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=5) AS add_image_failure \gset
\if :add_image_failure
    SET LOCAL ROLE pilot_owner;
    \ir migrations/005-image-failure.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=5)
       OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='app.fail_disabled_image(uuid,uuid,integer)'::regprocedure
                      AND proowner='pilot_owner'::regrole AND prosecdef)
       OR NOT has_function_privilege('pilot_app','app.fail_disabled_image(uuid,uuid,integer)','EXECUTE')
       OR has_function_privilege('pilot_worker','app.fail_disabled_image(uuid,uuid,integer)','EXECUTE')
    THEN RAISE EXCEPTION '停用原单受限函数或权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=6) AS add_chat_usage \gset
\if :add_chat_usage
    SET LOCAL ROLE pilot_owner;
    \ir migrations/006-chat-usage.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=6)
       OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='app.chat_usage'::regclass
           AND relowner='pilot_owner'::regrole AND relrowsecurity)
       OR (SELECT count(*) FROM pg_policy WHERE polrelid='app.chat_usage'::regclass)<>3
       OR (SELECT count(*) FROM pg_policy WHERE polrelid='app.chat_usage'::regclass
           AND polroles=ARRAY['pilot_app'::regrole::oid] AND polwithcheck IS NOT NULL AND (
               (polname='chat_owner' AND polpermissive AND polcmd='*' AND polqual IS NOT NULL)
               OR (polname='chat_register' AND NOT polpermissive AND polcmd='a')
               OR (polname='chat_settle' AND NOT polpermissive AND polcmd='w' AND polqual IS NOT NULL)))<>3
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND conname='fk_chat_usage_event' AND confrelid='app.memory_event'::regclass AND convalidated)
       OR has_any_column_privilege('pilot_worker','app.chat_usage','SELECT,INSERT,UPDATE')
       OR has_table_privilege('pilot_app','app.chat_usage','DELETE,TRUNCATE')
       OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid='app.chat_usage'::regclass
           AND a.attnum>0 AND NOT a.attisdropped AND (
               has_column_privilege('pilot_app',a.attrelid,a.attnum,'SELECT') <>
                   (a.attname NOT IN ('provider_request_id','billing_request_id'))
               OR has_column_privilege('pilot_app',a.attrelid,a.attnum,'INSERT') <>
                   (a.attname IN ('employee_id','event_key','model_id','template_version','status_code','step_no'))
               OR has_column_privilege('pilot_app',a.attrelid,a.attnum,'UPDATE') <>
                   (a.attname IN ('status_code','input_tokens','output_tokens','cache_hit_tokens','cache_miss_tokens',
                       'price_version','estimated_cost','provider_request_id'))))
    THEN RAISE EXCEPTION '对话用量表、员工隔离、结算策略或权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=7) AS add_image_scope \gset
\if :add_image_scope
    SET LOCAL ROLE pilot_owner;
    \ir migrations/007-image-scope.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=7)
       OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname='request_scope_code' AND atttypid='smallint'::regtype AND NOT attnotnull AND NOT atthasdef)
       OR NOT has_column_privilege('pilot_app','app.image_task','request_scope_code','INSERT')
       OR has_column_privilege('pilot_app','app.image_task','request_scope_code','UPDATE')
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid='app.image_task'::regclass
           AND conname IN ('ck_image_task_request_scope_code','ck_image_task_scope_mode') AND convalidated)<>2
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app.image_task'::regclass
           AND tgname='image_scope_guard' AND tgenabled IN ('A','O'))
       OR NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='app.ux_image_attempt_slot'::regclass
           AND indisunique AND indisvalid AND indrelid='app.image_attempt'::regclass
           AND pg_get_expr(indpred,indrelid)='(batch_id = ''b74e82d1-358d-48ec-918e-923b7e246a70''::uuid)')
       OR NOT has_function_privilege('pilot_app','app.check_self_image_quota()','EXECUTE')
       OR has_function_privilege('pilot_worker','app.check_self_image_quota()','EXECUTE')
       OR has_function_privilege('pilot_app','app.reserve_image_v6(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
       OR NOT has_function_privilege('pilot_app','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
       OR has_function_privilege('pilot_worker','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
    THEN RAISE EXCEPTION '本人自助生图用途、授权或原验收名额保护不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=8) AS add_image_template \gset
\if :add_image_template
    SET LOCAL ROLE pilot_owner;
    \ir migrations/008-image-template.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=8)
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.image_attempt'::regclass
           AND conname='ck_image_attempt_template_version' AND convalidated)
       OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer)'::regprocedure
           AND proowner='pilot_owner'::regrole AND prosecdef)
       OR has_column_privilege('pilot_app','app.image_attempt','template_version','UPDATE')
       OR NOT has_function_privilege('pilot_app','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer)','EXECUTE')
       OR has_function_privilege('pilot_worker','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer)','EXECUTE')
    THEN RAISE EXCEPTION '生图模板权限或版本约束不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=9) AS add_image_review \gset
\if :add_image_review
    SET LOCAL ROLE pilot_owner;
    \ir migrations/009-image-review.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname='reviewed_at' AND atttypid='timestamptz'::regtype AND NOT attnotnull AND NOT atthasdef)
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.image_task'::regclass
           AND conname='ck_image_task_reviewed_at' AND convalidated)
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app.image_task'::regclass
           AND tgname='image_review_reopen' AND tgenabled IN ('A','O'))
       OR has_column_privilege('pilot_app','app.image_task','reviewed_at','INSERT,UPDATE')
       OR has_function_privilege('pilot_app','app.review_image_receipt(uuid,uuid,text)','EXECUTE')
       OR has_function_privilege('pilot_worker','app.review_image_receipt(uuid,uuid,text)','EXECUTE')
    THEN RAISE EXCEPTION '生图人工核对权限或约束不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=10) AS add_chat_steps \gset
\if :add_chat_steps
    SET LOCAL ROLE pilot_owner;
    \ir migrations/010-chat-steps.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=10)
       OR NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d
           ON d.adrelid=a.attrelid AND d.adnum=a.attnum
           WHERE a.attrelid='app.chat_usage'::regclass AND a.attname='step_no'
           AND a.atttypid='smallint'::regtype AND a.attnotnull AND pg_get_expr(d.adbin,d.adrelid)='1'
           AND col_description(a.attrelid,a.attnum) LIKE '%请求序号%'
           AND has_column_privilege('pilot_app',a.attrelid,a.attnum,'INSERT')
           AND NOT has_column_privilege('pilot_app',a.attrelid,a.attnum,'UPDATE'))
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND conname='pk_chat_usage' AND convalidated
           AND pg_get_constraintdef(oid)='PRIMARY KEY (employee_id, event_key, step_no)')
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND conname='ck_chat_usage_step_no' AND convalidated
           AND pg_get_expr(conbin,conrelid)=CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=15)
             THEN CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((step_no >= 1) AND (step_no <= 32))' ELSE '((step_no >= 1) AND (step_no <= 12))' END ELSE '((step_no >= 1) AND (step_no <= 5))' END)
       OR NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='app.ux_chat_usage_pending'::regclass
           AND indrelid='app.chat_usage'::regclass AND indisunique AND indisvalid AND indnkeyatts=2
           AND pg_get_indexdef(indexrelid,1,false)='employee_id'
           AND pg_get_indexdef(indexrelid,2,false)='event_key'
           AND (EXISTS(SELECT FROM app.schema_migration WHERE version_no=16)
                OR pg_get_expr(indpred,indrelid)='(status_code = 10)'))
    THEN RAISE EXCEPTION '对话请求步骤、主键或单笔待核实保护不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=11) AS add_image_studio \gset
\if :add_image_studio
    SET LOCAL ROLE pilot_owner;
    \ir migrations/011-image-studio.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=11)
       OR (SELECT count(*) FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid
           WHERE c.oid IN ('app.image_reference'::regclass,'app.image_quality'::regclass)
             AND c.relowner='pilot_owner'::regrole AND c.relrowsecurity
             AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL AND p.polcmd='*'
             AND p.polroles=ARRAY['pilot_app'::regrole::oid])<>2
       OR (SELECT count(*) FROM pg_policy
           WHERE polrelid IN ('app.image_reference'::regclass,'app.image_quality'::regclass))<>2
       OR (SELECT count(*) FROM pg_attribute a JOIN pg_attrdef d
           ON d.adrelid=a.attrelid AND d.adnum=a.attnum
           WHERE a.attrelid='app.image_task'::regclass AND a.attnotnull AND NOT a.attisdropped
             AND (a.attname,a.atttypid,pg_get_expr(d.adbin,d.adrelid)) IN
                 (('aspect_ratio_code','smallint'::regtype,'10'),('archive_recovery_count','integer'::regtype,'0'))
             AND col_description(a.attrelid,a.attnum) IS NOT NULL)<>2
       OR NOT has_column_privilege('pilot_app','app.image_task','aspect_ratio_code','INSERT')
       OR has_column_privilege('pilot_app','app.image_task','aspect_ratio_code','UPDATE')
       OR NOT has_column_privilege('pilot_app','app.image_task','archive_recovery_count','UPDATE')
       OR has_column_privilege('pilot_app','app.image_task','archive_recovery_count','INSERT')
       OR has_any_column_privilege('pilot_worker','app.image_reference','SELECT,INSERT,UPDATE')
       OR has_any_column_privilege('pilot_worker','app.image_quality','SELECT,INSERT,UPDATE')
       OR has_table_privilege('pilot_app','app.image_reference','DELETE,TRUNCATE')
       OR has_table_privilege('pilot_app','app.image_quality','DELETE,TRUNCATE')
       OR has_any_column_privilege('pilot_app','app.image_reference','UPDATE')
       OR has_column_privilege('pilot_app','app.image_quality','criteria','UPDATE')
       OR has_column_privilege('pilot_app','app.image_quality','status_code','INSERT')
       OR NOT has_column_privilege('pilot_app','app.image_quality','status_code','UPDATE')
       OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('A','O') AND (tgrelid,tgname) IN (
           ('app.image_task'::regclass,'image_options_guard'),('app.image_task'::regclass,'image_task_cancel_quality'),
           ('app.employee_binding'::regclass,'employee_binding_cancel_quality'),
           ('app.image_reference'::regclass,'image_reference_guard'),
           ('app.image_quality'::regclass,'image_quality_registration'),('app.image_quality'::regclass,'image_quality_guard')))<>6
    THEN RAISE EXCEPTION '附加参考图、比例、归档恢复或质检保护不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=12) AS add_image_engine \gset
\if :add_image_engine
    SET LOCAL ROLE pilot_owner;
    \ir migrations/012-image-engine.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=12)
       OR NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d
           ON d.adrelid=a.attrelid AND d.adnum=a.attnum
           WHERE a.attrelid='app.image_task'::regclass AND a.attname='engine_code'
             AND a.atttypid='smallint'::regtype AND a.attnotnull AND NOT a.attisdropped
             AND pg_get_expr(d.adbin,d.adrelid)='10' AND col_description(a.attrelid,a.attnum) IS NOT NULL)
       OR NOT has_column_privilege('pilot_app','app.image_task','engine_code','INSERT')
       OR has_column_privilege('pilot_app','app.image_task','engine_code','UPDATE')
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid='app.image_task'::regclass
           AND conname IN ('ck_image_task_engine_code','ck_image_task_local')
           AND contype='c' AND convalidated AND conenforced)<>2
       OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('A','O') AND (tgrelid,tgname,tgfoid,tgtype) IN (
           ('app.image_task'::regclass,'image_task_guard','app.guard_image_task()'::regprocedure,7),
           ('app.image_task'::regclass,'image_progress_guard','app.guard_image_task()'::regprocedure,19),
           ('app.image_task'::regclass,'image_local_guard','app.finish_local_image()'::regprocedure,19),
           ('app.image_task'::regclass,'image_engine_guard','app.guard_image_engine()'::regprocedure,19),
           ('app.image_attempt'::regclass,'image_attempt_engine_guard','app.guard_image_engine()'::regprocedure,7),
           ('app.image_reference'::regclass,'image_reference_engine_guard','app.guard_image_engine()'::regprocedure,7)))<>6
    THEN RAISE EXCEPTION '本地执行方式、任务收尾或外发保护不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=13) AS add_agent_settings \gset
\if :add_agent_settings
    CREATE ROLE pilot_agent_admin NOLOGIN NOINHERIT;
    SET LOCAL ROLE pilot_owner;
    \ir migrations/013-agent-settings.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=13)
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pilot_agent_admin'
           AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR rolinherit))
       OR EXISTS (SELECT 1 FROM pg_auth_members WHERE 'pilot_agent_admin'::regrole IN (member,roleid))
       OR NOT EXISTS (SELECT 1 FROM app.agent_settings WHERE singleton=1 AND recovery_hours BETWEEN 1 AND 168
           AND config_version>0)
       OR (SELECT count(*) FROM pg_class WHERE oid IN ('app.agent_settings'::regclass,'app.agent_admin_audit'::regclass)
           AND relowner='pilot_owner'::regrole AND relrowsecurity)<>2
       OR NOT has_table_privilege('pilot_app','app.agent_settings','SELECT')
       OR has_any_column_privilege('pilot_app','app.agent_settings','INSERT,UPDATE')
       OR has_table_privilege('pilot_app','app.agent_settings','DELETE,TRUNCATE')
       OR has_any_column_privilege('pilot_app','app.agent_admin_audit','SELECT,INSERT,UPDATE')
       OR has_table_privilege('pilot_app','app.agent_admin_audit','DELETE,TRUNCATE')
       OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace='app'::regnamespace AND c.relkind IN ('r','v','p')
           AND (has_any_column_privilege('pilot_agent_admin',c.oid,'SELECT,INSERT,UPDATE')
           OR has_table_privilege('pilot_agent_admin',c.oid,'DELETE,TRUNCATE,TRIGGER')))
       OR (SELECT count(*) FROM pg_proc WHERE oid IN (
           'app.agent_admin_event(uuid,integer,integer,integer)'::regprocedure,
           'app.agent_setting_snapshot()'::regprocedure,
           'app.agent_setting_save(uuid,integer,integer)'::regprocedure)
           AND proowner='pilot_owner'::regrole AND prosecdef
           AND has_function_privilege('pilot_agent_admin',oid,'EXECUTE')
           AND NOT has_function_privilege('pilot_app',oid,'EXECUTE')
           AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE'))<>3
       OR (SELECT count(*) FROM pg_proc WHERE pronamespace='app'::regnamespace
           AND has_function_privilege('pilot_agent_admin',oid,'EXECUTE'))<>
           (CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN 14
                 WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=26) THEN 12
                 WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=24) THEN 10
                 WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=20) THEN 8
                 WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=19) THEN 7
                 WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=15) THEN 6 ELSE 3 END)
    THEN RAISE EXCEPTION 'Agent 配置、审计或独立管理角色权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=14) AS add_agent_runs \gset
\if :add_agent_runs
    SET LOCAL ROLE pilot_owner;
    \ir migrations/014-agent-recovery.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM app.schema_migration WHERE version_no=14)
       OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='app.agent_run'::regclass
          AND relowner='pilot_owner'::regrole AND relrowsecurity)
       OR NOT EXISTS(SELECT 1 FROM pg_policy WHERE polrelid='app.agent_run'::regclass
          AND polname='agent_owner' AND polqual IS NOT NULL AND polwithcheck IS NOT NULL)
       OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='app.agent_run'::regclass
          AND conname='fk_agent_run_event' AND convalidated AND confrelid='app.memory_event'::regclass)
       OR (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND NOT tgisinternal
          AND tgfoid='app.invalidate_agent_runs()'::regprocedure AND tgname IN
          ('agent_binding_changed','agent_memory_added','agent_memory_removed','agent_memory_changed'))<>4
       OR has_function_privilege('pilot_app','app.invalidate_agent_runs()','EXECUTE')
       OR has_any_column_privilege('pilot_worker','app.agent_run','SELECT,INSERT,UPDATE')
       OR has_column_privilege('pilot_app','app.agent_run','auth_version','UPDATE')
       OR has_table_privilege('pilot_app','app.agent_run','DELETE,TRUNCATE')
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.agent_run'::regclass AND attnum>0
          AND NOT attisdropped AND NULLIF(btrim(col_description(attrelid,attnum)), '') IS NULL)
    THEN RAISE EXCEPTION 'Agent 断点、员工隔离、撤权清理或恢复权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=15) AS add_agent_policy \gset
\if :add_agent_policy
    SET LOCAL ROLE pilot_owner;
    \ir migrations/015-agent-policy.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=15)
       OR NOT EXISTS(SELECT FROM app.agent_policy p CROSS JOIN app.agent_settings s WHERE p.config_version<=s.config_version)
       OR (SELECT count(*) FROM pg_class WHERE oid IN ('app.agent_policy'::regclass,'app.agent_step_event'::regclass)
           AND relowner='pilot_owner'::regrole AND relrowsecurity AND obj_description(oid,'pg_class') IS NOT NULL)<>2
       OR EXISTS (SELECT FROM pg_attribute WHERE attrelid IN ('app.agent_policy'::regclass,'app.agent_step_event'::regclass)
          AND attnum>0 AND NOT attisdropped AND NULLIF(btrim(col_description(attrelid,attnum)), '') IS NULL)
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid IN ('app.chat_usage'::regclass,'app.agent_run'::regclass)
           AND conname IN ('ck_agent_run_step','ck_chat_usage_step_no') AND convalidated
           AND pg_get_expr(conbin,conrelid)=CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((step_no >= 1) AND (step_no <= 32))' ELSE '((step_no >= 1) AND (step_no <= 12))' END)<>2
       OR NOT has_column_privilege('pilot_app','app.agent_run','task_sources','UPDATE')
       OR has_any_column_privilege('pilot_app','app.agent_policy','SELECT,INSERT,UPDATE')
       OR has_any_column_privilege('pilot_app','app.agent_step_event','SELECT,UPDATE')
       OR EXISTS (SELECT FROM pg_class c WHERE c.oid IN ('app.agent_policy'::regclass,'app.agent_step_event'::regclass)
          AND (has_table_privilege('pilot_app',c.oid,'DELETE,TRUNCATE,TRIGGER')
            OR has_any_column_privilege('pilot_worker',c.oid,'SELECT,INSERT,UPDATE')
            OR has_any_column_privilege('pilot_agent_admin',c.oid,'SELECT,INSERT,UPDATE')))
       OR EXISTS (SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass AND attnum>0 AND NOT attisdropped
          AND has_column_privilege('pilot_app',attrelid,attnum,'INSERT') <>
             (attname IN ('event_key','step_no','kind_code','tool_code','elapsed_ms')
                OR (attname='delivery_reason_code' AND EXISTS(SELECT FROM app.schema_migration WHERE version_no=20))))
       OR NOT EXISTS(SELECT FROM pg_policy WHERE polrelid='app.agent_step_event'::regclass
          AND polname='agent_step_append' AND polwithcheck IS NOT NULL AND polcmd='a')
       OR (SELECT count(*) FROM pg_proc WHERE oid IN ('app.agent_policy_snapshot()'::regprocedure,
           'app.agent_policy_save(uuid,integer,integer,integer,integer,integer,integer,integer,integer,integer,boolean,smallint[])'::regprocedure,
           'app.agent_overview()'::regprocedure,'app.agent_runtime_policy()'::regprocedure)
           AND proowner='pilot_owner'::regrole AND prosecdef
           AND has_function_privilege('pilot_agent_admin',oid,'EXECUTE')=(proname<>'agent_runtime_policy')
           AND has_function_privilege('pilot_app',oid,'EXECUTE')=(proname='agent_runtime_policy')
           AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE'))<>4
    THEN RAISE EXCEPTION 'Agent 策略、步骤、员工访问或管理汇总权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=16) AS add_agent_team \gset
\if :add_agent_team
    SET LOCAL ROLE pilot_owner;
    \ir migrations/016-agent-team.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=16)
       OR NOT EXISTS(SELECT FROM pg_index WHERE indexrelid='app.ux_chat_usage_pending'::regclass
           AND indrelid='app.chat_usage'::regclass AND indisunique AND indisvalid AND indnkeyatts=2
           AND pg_get_indexdef(indexrelid,1,false)='employee_id'
           AND pg_get_indexdef(indexrelid,2,false)='event_key'
           AND pg_get_expr(indpred,indrelid)='((status_code = 10) AND (template_version <> ALL (ARRAY[22, 23, 24, 26, 27])))'
           AND obj_description(indexrelid,'pg_class') IS NOT NULL)
       OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND conname='ck_chat_usage_team_step' AND convalidated AND obj_description(oid,'pg_constraint') IS NOT NULL
           AND regexp_replace(pg_get_expr(conbin,conrelid),'\s+',' ','g')=
             CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=23)
             THEN CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 11)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 32)) WHEN (template_version = 27) THEN ((step_no >= 2) AND (step_no <= 4)) ELSE true END)' ELSE '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 11)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 12)) WHEN (template_version = 27) THEN ((step_no >= 2) AND (step_no <= 4)) ELSE true END)' END
             WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=22)
             THEN CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 6)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 32)) WHEN (template_version = 27) THEN (step_no = 2) ELSE true END)' ELSE '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 6)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 12)) WHEN (template_version = 27) THEN (step_no = 2) ELSE true END)' END
             WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=21)
             THEN '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 6)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 5)) WHEN (template_version = 27) THEN (step_no = 2) ELSE true END)'
             ELSE '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 6)) WHEN (template_version = 26) THEN (step_no = 1) WHEN (template_version = 27) THEN (step_no = 2) ELSE true END)' END)
       OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='app.chat_usage'::regclass
           AND tgenabled='O' AND tgname='chat_batch_guard' AND tgfoid='app.guard_chat_batch()'::regprocedure
           AND pg_get_triggerdef(oid)='CREATE TRIGGER chat_batch_guard AFTER INSERT ON app.chat_usage FOR EACH ROW WHEN ((new.status_code = 10)) EXECUTE FUNCTION app.guard_chat_batch()')
       OR NOT EXISTS(SELECT FROM pg_proc WHERE oid='app.guard_chat_batch()'::regprocedure
           AND proowner='pilot_owner'::regrole AND NOT prosecdef
           AND NOT has_function_privilege('pilot_app',oid,'EXECUTE')
           AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE'))
    THEN RAISE EXCEPTION '协作登记、并行步骤或批次隔离保护不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=17) AS add_agent_diagnostics \gset
\if :add_agent_diagnostics
    SET LOCAL ROLE pilot_owner;
    \ir migrations/017-agent-diagnostics.sql
    RESET ROLE;
\endif

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=18) AS add_agent_quality \gset
\if :add_agent_quality
    SET LOCAL ROLE pilot_owner;
    \ir migrations/018-agent-quality.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=18)
       OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND conname='ck_chat_usage_quality_step' AND contype='c' AND convalidated
           AND pg_get_expr(conbin,conrelid)=CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=22)
             THEN CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((template_version <> ALL (ARRAY[30, 34])) OR ((step_no >= 1) AND (step_no <= 32)))' ELSE '((template_version <> ALL (ARRAY[30, 34])) OR ((step_no >= 1) AND (step_no <= 12)))' END
             WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=21)
             THEN '((template_version <> 30) OR (step_no = ANY (ARRAY[2, 4, 5, 6, 7])))'
             ELSE '((template_version <> 30) OR (step_no = ANY (ARRAY[2, 4])))' END)
       OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.agent_step_event'::regclass
           AND conname='ck_agent_step_kind' AND contype='c' AND convalidated
           AND pg_get_expr(conbin,conrelid)='(kind_code = ANY (ARRAY[10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250, 260, 270, 280, 290]))')
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass
           AND attname='kind_code' AND attnotnull AND NOT atthasdef AND atttypid='smallint'::regtype
           AND col_description(attrelid,attnum)='事件类型。10=工具完成，20=纠错，30=重新规划，40=只读重试，50=参数异常，60=权限拒绝，70=超时，80=待核实，90=服务不可用，100=输出异常，110=重复调用，120=预算耗尽，130=缺少上下文，140=已取消，150=版本失效，160=模型完成，170=工具回执结构异常，180=非空参数，190=重复调用，200=多项调用，210=工具不匹配，220=分派不完整，230=结构化答复异常，240=自主协作，250=本地完成，260=已保存任务约束，270=答案校验通过，280=答案校验修正，290=答案需要澄清。无默认值，不能为空。')
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass
           AND attname='step_no' AND col_description(attrelid,attnum)=CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '任务步骤序号。外发时对应本轮模型请求序号，纯本地任务从 1 开始。范围 1 至 32，无默认值，不能为空。' ELSE '任务步骤序号。外发时对应本轮模型请求序号，纯本地任务从 1 开始。范围 1 至 12，无默认值，不能为空。' END)
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass
           AND attname='template_version' AND col_description(attrelid,attnum)='对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策，30=最终答案校验'||
             CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=24)
               THEN '，31=批量生图意图，32=批量生图决策，33=以图生图决策，34=动态规划，35=只读工具选择，36=工具结果核对。'
               WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=22)
               THEN '，31=批量生图意图，32=批量生图决策，33=以图生图决策，34=动态规划。' ELSE '。' END)
    THEN RAISE EXCEPTION 'v18 答案校验步骤约束、事件字典或模板注释不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=19) AS add_agent_cost \gset
\if :add_agent_cost
    SET LOCAL ROLE pilot_owner;
    \ir migrations/019-agent-cost.sql
    RESET ROLE;
\endif
DO $$ DECLARE
    summary regprocedure:='app.agent_cost_summary()'::regprocedure;
    reconcile regprocedure:='app.reconcile_chat_cost(text,integer,integer,numeric)'::regprocedure;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=19)
       OR (SELECT count(*) FROM pg_attribute a WHERE attrelid='app.chat_usage'::regclass
           AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef AND col_description(attrelid,attnum) IS NOT NULL
           AND ((attname IN ('cache_hit_tokens','cache_miss_tokens') AND atttypid='integer'::regtype)
             OR (attname='price_version' AND atttypid='smallint'::regtype
                 AND col_description(attrelid,attnum) LIKE '%10=2026-12-29 空闲，20=2026-12-29 高峰%')
             OR (attname='estimated_cost' AND format_type(atttypid,atttypmod)='numeric(20,10)')
             OR (attname='provider_request_id' AND format_type(atttypid,atttypmod)='character varying(128)')
             OR (attname='billing_request_id' AND atttypid='uuid'::regtype)))<>6
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass AND contype='c' AND convalidated
           AND ((conname='ck_chat_usage_cache' AND pg_get_expr(conbin,conrelid) LIKE '%cache_hit_tokens%+%cache_miss_tokens%= input_tokens%IS TRUE%')
             OR (conname='ck_chat_usage_price_version' AND pg_get_expr(conbin,conrelid)='(price_version = ANY (ARRAY[10, 20]))')
             OR (conname='ck_chat_usage_estimate' AND pg_get_expr(conbin,conrelid) LIKE '%estimated_cost =%0.00000002%0.000001%0.000004%WHEN 10 THEN 1%WHEN 20 THEN 2%IS TRUE%')
             OR (conname='ck_chat_usage_provider' AND pg_get_expr(conbin,conrelid) LIKE '%^[a-zA-Z0-9_-]{1,128}$%')
             OR (conname='ck_chat_usage_billing' AND pg_get_expr(conbin,conrelid) LIKE '%billing_request_id IS NULL%cost IS NULL%')))<>5
       OR (SELECT count(*) FROM pg_index WHERE indrelid='app.chat_usage'::regclass AND indisvalid AND NOT indisunique
           AND indnkeyatts=1 AND ((indexrelid='app.idx_chat_usage_created'::regclass AND indpred IS NULL
                 AND pg_get_indexdef(indexrelid,1,true)='created_at')
             OR (indexrelid='app.idx_chat_usage_provider'::regclass AND pg_get_expr(indpred,indrelid)='(provider_request_id IS NOT NULL)'
                 AND pg_get_indexdef(indexrelid,1,true)='provider_request_id')))<>2
    THEN RAISE EXCEPTION '计费字段、价格版本、费用约束或账本索引不匹配'; END IF;
    IF (SELECT count(*) FROM pg_proc WHERE oid IN (summary,reconcile) AND proowner='pilot_owner'::regrole
           AND proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND prosecdef=(oid=summary))<>2
       OR NOT has_function_privilege('pilot_agent_admin',summary,'EXECUTE')
       OR has_function_privilege('pilot_app',summary,'EXECUTE') OR has_function_privilege('pilot_worker',summary,'EXECUTE')
       OR has_any_column_privilege('pilot_agent_admin','app.chat_usage','SELECT,INSERT,UPDATE')
       OR EXISTS (SELECT FROM unnest(ARRAY['pilot_app','pilot_agent_admin','pilot_worker']) actor
           WHERE has_function_privilege(actor,reconcile,'EXECUTE')
              OR has_column_privilege(actor,'app.chat_usage','cost','UPDATE')
              OR has_column_privilege(actor,'app.chat_usage','provider_request_id','SELECT')
              OR has_column_privilege(actor,'app.chat_usage','billing_request_id','SELECT,UPDATE'))
    THEN RAISE EXCEPTION '费用汇总或账单核对权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=20) AS add_agent_delivery \gset
\if :add_agent_delivery
    SET LOCAL ROLE pilot_owner;
    \ir migrations/020-agent-delivery.sql
    RESET ROLE;
\endif
DO $$ DECLARE
    summary regprocedure:='app.agent_delivery_summary()'::regprocedure;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=20)
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_step_event'::regclass
           AND attname='delivery_reason_code' AND atttypid='smallint'::regtype AND NOT attnotnull AND NOT atthasdef
           AND col_description(attrelid,attnum)='未交付原因。10=模型请求澄清，20=预算不符，30=排班不符，40=篇幅不符，50=名称不符，60=格式或其他约束，70=结构化结果不完整。默认 NULL 表示非澄清事件或旧版未细分。')
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid='app.agent_step_event'::regclass
           AND contype='c' AND convalidated AND conenforced AND (
              (conname='ck_agent_delivery_reason' AND pg_get_expr(conbin,conrelid)='(delivery_reason_code = ANY (ARRAY[10, 20, 30, 40, 50, 60, 70]))')
           OR (conname='ck_agent_delivery_kind' AND pg_get_expr(conbin,conrelid)='((delivery_reason_code IS NULL) OR (kind_code = 290))')))<>2
       OR NOT EXISTS(SELECT FROM pg_index WHERE indexrelid='app.idx_agent_step_turn'::regclass
           AND indrelid='app.agent_step_event'::regclass AND indisvalid AND indisready AND indpred IS NULL
           AND NOT indisunique AND indnatts=2 AND pg_get_indexdef(indexrelid,1,true)='employee_id'
           AND pg_get_indexdef(indexrelid,2,true)='event_key')
    THEN RAISE EXCEPTION '文字协作交付原因、关联约束或事件索引不匹配'; END IF;
    IF NOT EXISTS(SELECT FROM pg_proc WHERE oid=summary AND proowner='pilot_owner'::regrole
           AND proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND prosecdef AND provolatile='s'
           AND prorettype='jsonb'::regtype AND NOT proretset)
       OR NOT has_function_privilege('pilot_agent_admin',summary,'EXECUTE')
       OR has_function_privilege('pilot_app',summary,'EXECUTE') OR has_function_privilege('pilot_worker',summary,'EXECUTE')
       OR NOT has_column_privilege('pilot_app','app.agent_step_event','delivery_reason_code','INSERT')
    THEN RAISE EXCEPTION '文字协作交付汇总或原因记录权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=21) AS add_send \gset
\if :add_send
    SET LOCAL ROLE pilot_owner;
    \ir migrations/021-send.sql
    RESET ROLE;
\endif
DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=21)
       OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.image_task'::regclass
           AND conname='ck_image_task_versions' AND convalidated AND conenforced
           AND pg_get_expr(conbin,conrelid)='((auth_version > 0) AND (version_no > 0) AND ((output_no >= 1) AND (output_no <= 5)))')
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname='output_no' AND attnotnull AND atttypid='integer'::regtype
           AND col_description(attrelid,attnum)='原消息内的出图序号，整数 1 至 5，默认 1，不能为空。员工、会话、事件和序号联合去重。')
       OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.image_task'::regclass
           AND conname='uq_image_task_key' AND convalidated AND conenforced
           AND pg_get_constraintdef(oid)='UNIQUE (employee_id, session_key, event_key, output_no)')
       OR (NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=22) AND
           (SELECT count(*) FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND convalidated AND conenforced AND obj_description(oid,'pg_constraint') IS NOT NULL AND (
             (conname='ck_chat_usage_team_step' AND regexp_replace(pg_get_expr(conbin,conrelid),'\s+',' ','g')=
              '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 6)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 5)) WHEN (template_version = 27) THEN (step_no = 2) ELSE true END)')
             OR (conname='ck_chat_usage_quality_step' AND pg_get_expr(conbin,conrelid)=
              '((template_version <> 30) OR (step_no = ANY (ARRAY[2, 4, 5, 6, 7])))')))<>2)
    THEN RAISE EXCEPTION 'Send 分支序号、消息去重或协作步骤约束不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=22) AS add_work \gset
\if :add_work
    SET LOCAL ROLE pilot_owner;
    \ir migrations/022-work-records.sql
    RESET ROLE;
\endif
SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=23) AS add_team_retry \gset
\if :add_team_retry
    SET LOCAL ROLE pilot_owner;
    \ir migrations/023-team-retry.sql
    RESET ROLE;
\endif
DO $$ DECLARE
    objects oid[]:=ARRAY['app.agent_branch'::regclass,'app.agent_work'::regclass,'app.agent_lesson'::regclass];
BEGIN
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=22)
       OR NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=23)
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND convalidated AND conenforced AND obj_description(oid,'pg_constraint') IS NOT NULL AND (
             (conname='ck_chat_usage_team_step' AND obj_description(oid,'pg_constraint')=
              CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '仅限制待核实请求。22/23/24 清单处理可用步骤 2 至 11，26 起草可用步骤 1 至 32，27 风险评估可用步骤 2 至 4。每次重试独立登记，保留历史终态。' ELSE '仅限制待核实请求。22/23/24 清单处理可用步骤 2 至 11，26 起草可用步骤 1 至 12，27 风险评估可用步骤 2 至 4。每次重试独立登记，保留历史终态。' END
              AND regexp_replace(pg_get_expr(conbin,conrelid),'\s+',' ','g')=CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 11)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 32)) WHEN (template_version = 27) THEN ((step_no >= 2) AND (step_no <= 4)) ELSE true END)' ELSE '((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 11)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 12)) WHEN (template_version = 27) THEN ((step_no >= 2) AND (step_no <= 4)) ELSE true END)' END)
             OR (conname='ck_chat_usage_quality_step' AND pg_get_expr(conbin,conrelid)=CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=27) THEN '((template_version <> ALL (ARRAY[30, 34])) OR ((step_no >= 1) AND (step_no <= 32)))' ELSE '((template_version <> ALL (ARRAY[30, 34])) OR ((step_no >= 1) AND (step_no <= 12)))' END)))<>2
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass AND attname='template_version'
               AND col_description(attrelid,attnum) LIKE CASE WHEN EXISTS(SELECT FROM app.schema_migration WHERE version_no=24) THEN '%，34=动态规划，35=只读工具选择，36=工具结果核对。' ELSE '%，34=动态规划。' END)
       OR (SELECT regexp_count(prosrc,'template_version=34') FROM pg_proc
               WHERE oid='app.agent_delivery_summary()'::regprocedure)<>2
    THEN RAISE EXCEPTION '动态规划与终审步骤约束、模板或交付统计不匹配'; END IF;
    IF (SELECT count(*) FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid
          WHERE c.oid=ANY(objects) AND c.relowner='pilot_owner'::regrole AND c.relrowsecurity
            AND obj_description(c.oid,'pg_class') IS NOT NULL AND p.polname IN ('branch_owner','work_owner','lesson_owner')
            AND p.polroles=ARRAY['pilot_app'::regrole::oid] AND p.polcmd='*' AND p.polpermissive
            AND pg_get_expr(p.polqual,c.oid) LIKE '%employee_id = app.employee_id()%app.binding_active(auth_version)%'
            AND pg_get_expr(p.polwithcheck,c.oid) LIKE '%employee_id = app.employee_id()%app.binding_active(auth_version)%')<>3
       OR (SELECT count(*) FROM pg_policy WHERE polrelid=ANY(objects))<>4
       OR NOT EXISTS(SELECT FROM pg_policy WHERE polrelid='app.agent_work'::regclass AND polcmd='d'
           AND NOT polpermissive AND polname='work_delete_root' AND pg_get_expr(polqual,polrelid)='(id = root_id)')
       OR (SELECT count(*) FROM pg_attribute WHERE attrelid=ANY(objects) AND attnum>0 AND NOT attisdropped
           AND nullif(btrim(col_description(attrelid,attnum)),'') IS NOT NULL)<>24
       OR EXISTS(SELECT FROM unnest(objects) t WHERE has_any_column_privilege('pilot_agent_admin',t,'SELECT,INSERT,UPDATE')
           OR has_any_column_privilege('pilot_worker',t,'SELECT,INSERT,UPDATE')
           OR NOT has_table_privilege('pilot_app',t,'SELECT')
           OR has_table_privilege('pilot_app',t,'TRUNCATE,TRIGGER')
           OR has_table_privilege('pilot_worker',t,'DELETE,TRUNCATE,TRIGGER')
           OR has_table_privilege('pilot_agent_admin',t,'DELETE,TRUNCATE,TRIGGER'))
       OR has_any_column_privilege('pilot_app','app.agent_work','UPDATE')
       OR has_any_column_privilege('pilot_app','app.agent_branch','UPDATE')
       OR has_table_privilege('pilot_app','app.agent_branch','DELETE')
       OR EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.agent_lesson'::regclass AND attnum>0 AND NOT attisdropped
           AND (has_column_privilege('pilot_app',attrelid,attnum,'INSERT')<>(attname IN ('employee_id','id','work_id','auth_version','style_code'))
             OR has_column_privilege('pilot_app',attrelid,attnum,'UPDATE')<>(attname IN ('status_code','style_code','version_no'))))
    THEN RAISE EXCEPTION '分支、方案或经验的策略、授权或注释不匹配'; END IF;
    IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.agent_run'::regclass AND convalidated AND conenforced
           AND conname='fk_agent_run_parent_work' AND confrelid='app.agent_work'::regclass
           AND pg_get_constraintdef(oid)='FOREIGN KEY (employee_id, parent_work_id) REFERENCES app.agent_work(employee_id, id) ON DELETE SET NULL (parent_work_id)')
       OR NOT has_column_privilege('pilot_app','app.agent_run','parent_work_id','INSERT')
       OR has_column_privilege('pilot_app','app.agent_run','parent_work_id','UPDATE')
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid=ANY(objects) AND contype='f' AND convalidated AND conenforced
          AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (employee_id, %REFERENCES app.%employee_id,%')<>6
       OR (SELECT count(*) FROM pg_constraint WHERE conrelid='app.agent_lesson'::regclass AND convalidated AND conenforced
          AND ((conname='ck_agent_lesson_status' AND pg_get_expr(conbin,conrelid)='(status_code = ANY (ARRAY[10, 20, 30]))')
            OR (conname='ck_agent_lesson_style' AND pg_get_expr(conbin,conrelid)='(style_code = ANY (ARRAY[10, 20, 30, 40, 50, 60]))')))<>2
       OR (SELECT count(*) FROM pg_attribute WHERE attrelid='app.agent_lesson'::regclass
          AND atttypid='smallint'::regtype AND attnotnull AND (
            (attname='status_code' AND atthasdef AND col_description(attrelid,attnum)='任务经验状态。10=待确认，20=生效，30=停用。默认 10，不能为空。')
            OR (attname='style_code' AND NOT atthasdef AND col_description(attrelid,attnum)='本人选择的写作建议。10=先给结论，再说明理由，20=使用短句，减少重复，30=分段并添加小标题，40=按步骤列出清单，50=单列风险和应对建议，60=用简短示例说明要点。无默认值，不能为空。')))<>2
       OR NOT EXISTS(SELECT FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
          WHERE a.attrelid='app.agent_lesson'::regclass AND a.attname='status_code' AND pg_get_expr(d.adbin,d.adrelid)='10')
       OR (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgname,tgfoid) IN (
          ('app.agent_work'::regclass,'work_parent_guard','app.guard_work_parent()'::regprocedure),
          ('app.agent_run'::regclass,'work_removed','app.clear_work_references()'::regprocedure),
          ('app.agent_run'::regclass,'run_data_clear','app.clear_run_data()'::regprocedure),
          ('app.agent_lesson'::regclass,'lesson_edit_guard','app.guard_lesson_edit()'::regprocedure),
          ('app.agent_lesson'::regclass,'lesson_removed','app.expire_lesson_runs()'::regprocedure),
          ('app.agent_lesson'::regclass,'lesson_changed','app.expire_lesson_runs()'::regprocedure)))<>6
       OR NOT EXISTS(SELECT FROM pg_proc WHERE oid='app.work_steps(text)'::regprocedure AND prosecdef
          AND proowner='pilot_owner'::regrole AND proconfig=ARRAY['search_path=pg_catalog, pg_temp']
          AND has_function_privilege('pilot_app',oid,'EXECUTE') AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE')
          AND NOT has_function_privilege('pilot_agent_admin',oid,'EXECUTE'))
    THEN RAISE EXCEPTION '方案关联、经验字典、清理触发器或任务步骤权限不匹配'; END IF;
END $$;

SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=24) AS add_connectors \gset
\if :add_connectors
    SET LOCAL ROLE pilot_owner;
    \ir migrations/024-connectors.sql
    RESET ROLE;
\endif
\ir migrations/024-connectors-check.sql

SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=25) AS add_project \gset
\if :add_project
    SET LOCAL ROLE pilot_owner;
    \ir migrations/025-project.sql
    RESET ROLE;
\endif
\ir migrations/025-project-check.sql

SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=26) AS add_budget \gset
\if :add_budget
    SET LOCAL ROLE pilot_owner;
    \ir migrations/026-budget.sql
    RESET ROLE;
\endif
\ir migrations/026-budget-check.sql

SELECT NOT EXISTS (SELECT FROM app.schema_migration WHERE version_no=27) AS add_limits \gset
\if :add_limits
    SET LOCAL ROLE pilot_owner;
    \ir migrations/027-limits.sql
    RESET ROLE;
\endif
\ir migrations/027-limits-check.sql

\set app_secret `cat /run/secrets/db_app`
\set worker_secret `cat /run/secrets/db_worker`
SELECT length(btrim(:'app_secret')) > 0 AND length(btrim(:'worker_secret')) > 0
       AND :'app_secret' <> :'worker_secret' AS secrets_valid \gset
\if :secrets_valid
    ALTER ROLE pilot_app PASSWORD :'app_secret';
    ALTER ROLE pilot_worker PASSWORD :'worker_secret';
\else
    DO $$ BEGIN RAISE EXCEPTION '应用和作业凭据不能为空或相同'; END $$;
\endif
-- 无管理凭据的隔离测试集群保持角色禁止登录，不复用员工或作业凭据。
\set agent_secret `if [ -r /run/secrets/db_agent_admin ]; then cat /run/secrets/db_agent_admin; fi`
SELECT length(:'agent_secret')>0 AS has_agent_secret,
       length(:'agent_secret')>=32 AND :'agent_secret' NOT IN (:'app_secret',:'worker_secret') AS agent_secret_valid \gset
\if :has_agent_secret
    \if :agent_secret_valid
        ALTER ROLE pilot_agent_admin LOGIN PASSWORD :'agent_secret';
    \else
        DO $$ BEGIN RAISE EXCEPTION '独立管理角色凭据不符合要求'; END $$;
    \endif
\else
    ALTER ROLE pilot_agent_admin NOLOGIN PASSWORD NULL;
\endif
\unset agent_secret
\unset app_secret
\unset worker_secret
COMMIT;
