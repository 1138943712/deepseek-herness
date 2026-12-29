\set ON_ERROR_STOP on
-- 只在全新的、独立的 PostgreSQL 18 测试集群运行，不能指向已安装的库或工作区。
DO $$ BEGIN
    IF current_database() <> 'pilot' OR to_regnamespace('app') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('pilot_owner','pilot_app','pilot_worker'))
       OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p'))
    THEN RAISE EXCEPTION '安装与回退演练需要空白、独立的 pilot 测试集群'; END IF;
END $$;
\ir ../../db/migrate.sql
SELECT set_config('test.first_install', 'app.asset'::regclass::oid::text, false);
SELECT set_config('test.first_memory', 'app.memory_version'::regclass::oid::text, false);
SELECT set_config('test.first_review', 'app.memory_review'::regclass::oid::text, false);
SELECT set_config('test.first_image', 'app.image_task'::regclass::oid::text, false);
SELECT set_config('test.first_chat', 'app.chat_usage'::regclass::oid::text, false);
\ir ../../db/migrate.sql
DO $$ BEGIN
    IF current_setting('test.first_install') <> 'app.asset'::regclass::oid::text
       OR current_setting('test.first_memory') <> 'app.memory_version'::regclass::oid::text
       OR current_setting('test.first_review') <> 'app.memory_review'::regclass::oid::text
       OR current_setting('test.first_image') <> 'app.image_task'::regclass::oid::text
       OR current_setting('test.first_chat') <> 'app.chat_usage'::regclass::oid::text
       OR (SELECT count(*) FROM app.employee_binding) <> 2
    THEN RAISE EXCEPTION '重入重建了表或重复登记员工'; END IF;
END $$;
SET pilot.connector_test='new-cluster';
\ir connector-policy.sql
\ir agent-budget.sql
\ir agent-limits.sql
\ir send.sql
\ir rls.sql
\ir memory.sql
\ir review.sql
\ir image.sql
\ir chat.sql
\ir image-scope.sql
\ir image-studio.sql
\ir image-engine.sql
\ir agent-recovery.sql
\ir agent-policy.sql
\ir agent-team.sql
\ir agent-diagnostics.sql
\ir agent-quality.sql
\ir agent-cost.sql
\ir agent-delivery.sql
\ir rollback-seven.sql
\ir rollback-seven.sql
\ir ../../db/rollback-team-retry.sql
\ir ../../db/rollback-work-records.sql
\ir ../../db/rollback-work-records.sql
\ir ../../db/rollback-send.sql
\ir ../../db/rollback-send.sql
\ir ../../db/rollback-agent-delivery.sql
\ir ../../db/rollback-agent-delivery.sql
\ir ../../db/rollback-agent-cost.sql
\ir ../../db/rollback-agent-cost.sql
\ir ../../db/rollback-agent-quality.sql
\ir ../../db/rollback-agent-quality.sql
\ir ../../db/rollback-agent-diagnostics.sql
\ir ../../db/rollback-agent-diagnostics.sql
\ir ../../db/rollback-agent-team.sql
\ir ../../db/rollback-agent-team.sql
\ir ../../db/rollback-agent-policy.sql
\ir ../../db/rollback-agent-policy.sql
\ir ../../db/rollback-agent-recovery.sql
\ir ../../db/migrate.sql
\ir agent-settings.sql
\ir rollback-seven.sql
\ir ../../db/rollback-team-retry.sql
\ir ../../db/rollback-work-records.sql
\ir ../../db/rollback-send.sql
\ir ../../db/rollback-agent-delivery.sql
\ir ../../db/rollback-agent-cost.sql
\ir ../../db/rollback-agent-quality.sql
\ir ../../db/rollback-agent-diagnostics.sql
\ir ../../db/rollback-agent-team.sql
\ir ../../db/rollback-agent-policy.sql
\ir ../../db/rollback-agent-recovery.sql
\ir ../../db/rollback-agent-settings.sql
\ir ../../db/rollback-agent-settings.sql
\ir ../../db/rollback-image-engine.sql
\ir ../../db/rollback-image-engine.sql
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>11
       OR to_regprocedure('app.finish_local_image()') IS NOT NULL OR to_regprocedure('app.guard_image_engine()') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname='engine_code' AND NOT attisdropped)
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app.image_task'::regclass
           AND tgname='image_task_guard' AND tgtype=23 AND tgenabled='O')
    THEN RAISE EXCEPTION 'v12 回退未恢复原任务保护'; END IF;
END $$;
\ir ../../db/rollback-image-studio.sql
\ir ../../db/rollback-image-studio.sql
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>10
       OR to_regclass('app.image_reference') IS NOT NULL OR to_regclass('app.image_quality') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname IN ('aspect_ratio_code','archive_recovery_count') AND NOT attisdropped)
    THEN RAISE EXCEPTION 'v11 回退不完整'; END IF;
END $$;
\ir ../../db/rollback-chat-steps.sql
\ir ../../db/rollback-chat-steps.sql
DO $$ BEGIN
    IF (SELECT count(*) FROM app.schema_migration)<>9
       OR to_regclass('app.ux_chat_usage_pending') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass
           AND attname='step_no' AND NOT attisdropped)
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
           AND conname='pk_chat_usage' AND pg_get_constraintdef(oid)='PRIMARY KEY (employee_id, event_key)')
    THEN RAISE EXCEPTION '回退未恢复 v9 对话用量结构'; END IF;
END $$;
\ir ../../db/rollback-image-review.sql
\ir ../../db/rollback-image-review.sql
\ir ../../db/rollback-image-template.sql
\ir ../../db/rollback-image-template.sql
DO $$ BEGIN
    IF to_regprocedure('app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer)') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration)<>7
       OR NOT has_function_privilege('pilot_app','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
    THEN RAISE EXCEPTION '模板版本回退未保留原生图接口'; END IF;
END $$;
\ir ../../db/rollback-image-scope.sql
\ir ../../db/rollback-image-scope.sql
DO $$ BEGIN
    IF to_regprocedure('app.check_self_image_quota()') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration)<>6
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='app.image_task'::regclass
           AND attname='request_scope_code' AND NOT attisdropped)
       OR NOT has_function_privilege('pilot_app','app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb)','EXECUTE')
    THEN RAISE EXCEPTION '自助用途回退未保留 v6 或残留 v7 对象'; END IF;
END $$;
\ir image.sql
\ir ../../db/rollback-chat-usage.sql
\ir ../../db/rollback-chat-usage.sql
DO $$ BEGIN
    IF to_regclass('app.chat_usage') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration) <> 5
       OR to_regprocedure('app.fail_disabled_image(uuid,uuid,integer)') IS NULL
    THEN RAISE EXCEPTION '对话用量回退未保留 v5 或残留 v6 对象'; END IF;
END $$;
\ir ../../db/rollback-image-failure.sql
\ir ../../db/rollback-image-failure.sql
DO $$ BEGIN
    IF current_setting('test.first_image') <> 'app.image_task'::regclass::oid::text
       OR to_regprocedure('app.fail_disabled_image(uuid,uuid,integer)') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration) <> 4
    THEN RAISE EXCEPTION '停用失败函数回退未保留 v4 或残留 v5 对象'; END IF;
END $$;
\ir ../../db/rollback-image.sql
\ir ../../db/rollback-image.sql
DO $$ BEGIN
    IF current_setting('test.first_review') <> 'app.memory_review'::regclass::oid::text
       OR to_regclass('app.image_task') IS NOT NULL OR to_regclass('app.image_attempt') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration) <> 3
    THEN RAISE EXCEPTION '生图回退未保留 v3 或残留 v4 对象'; END IF;
END $$;
\ir ../../db/rollback-review.sql
\ir ../../db/rollback-review.sql
DO $$ BEGIN
    IF current_setting('test.first_memory') <> 'app.memory_version'::regclass::oid::text
       OR to_regclass('app.memory_review') IS NOT NULL OR to_regclass('app.memory_usage') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration) <> 2
    THEN RAISE EXCEPTION '整理回退未保留 v2 或残留 v3 对象'; END IF;
END $$;
\ir ../../db/rollback-memory.sql
\ir ../../db/rollback-memory.sql
DO $$ BEGIN
    IF current_setting('test.first_install') <> 'app.asset'::regclass::oid::text
       OR to_regclass('app.memory_version') IS NOT NULL
       OR to_regprocedure('app.prune_memory()') IS NOT NULL
       OR (SELECT count(*) FROM app.schema_migration) <> 1
    THEN RAISE EXCEPTION '记忆回退未保留 v1 或残留 v2 对象'; END IF;
END $$;
\ir rls.sql
\ir ../../db/rollback.sql
\ir ../../db/rollback.sql
DO $$ BEGIN
    IF to_regnamespace('app') IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('pilot_owner','pilot_app','pilot_worker'))
    THEN RAISE EXCEPTION '空库回退后仍有对象'; END IF;
END $$;
\ir ../../db/migrate.sql
\ir rls.sql
\ir memory.sql
-- 带有 v1 数据的升级单独演练。数据只留在专用测试集群中，不触及真实部署。
\ir rollback-seven.sql
\ir ../../db/rollback-team-retry.sql
\ir ../../db/rollback-work-records.sql
\ir ../../db/rollback-send.sql
\ir ../../db/rollback-agent-delivery.sql
\ir ../../db/rollback-agent-cost.sql
\ir ../../db/rollback-agent-quality.sql
\ir ../../db/rollback-agent-diagnostics.sql
\ir ../../db/rollback-agent-team.sql
\ir ../../db/rollback-agent-policy.sql
\ir ../../db/rollback-agent-recovery.sql
\ir ../../db/rollback-agent-settings.sql
\ir ../../db/rollback-image-engine.sql
\ir ../../db/rollback-image-studio.sql
\ir ../../db/rollback-chat-steps.sql
\ir ../../db/rollback-image-review.sql
\ir ../../db/rollback-image-template.sql
\ir ../../db/rollback-image-scope.sql
\ir ../../db/rollback-chat-usage.sql
\ir ../../db/rollback-image-failure.sql
\ir ../../db/rollback-image.sql
\ir ../../db/rollback-review.sql
\ir ../../db/rollback-memory.sql
INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
VALUES (101,801,gen_random_uuid(),repeat('a',64),80,2,2);
UPDATE app.employee_binding SET status_code=20 WHERE employee_id=101;
\ir ../../db/migrate.sql
\ir ../../db/migrate.sql
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.asset WHERE employee_id=101 AND asset_id=801)
       OR NOT EXISTS (SELECT 1 FROM app.asset_check WHERE employee_id=101 AND asset_id=801 AND frozen_at IS NOT NULL)
       OR NOT EXISTS (SELECT 1 FROM app.employee_binding WHERE employee_id=101 AND status_code=20
                      AND disabled_at IS NOT NULL AND auth_version=2)
    THEN RAISE EXCEPTION '升级丢失 v1 业务记录、绑定或授权状态'; END IF;
END $$;
UPDATE app.employee_binding SET status_code=10 WHERE employee_id=101;
\ir memory.sql
\ir rollback-seven.sql
\ir ../../db/rollback-team-retry.sql
\ir ../../db/rollback-work-records.sql
\ir ../../db/rollback-send.sql
\ir ../../db/rollback-agent-delivery.sql
\ir ../../db/rollback-agent-cost.sql
\ir ../../db/rollback-agent-quality.sql
\ir ../../db/rollback-agent-diagnostics.sql
\ir ../../db/rollback-agent-team.sql
\ir ../../db/rollback-agent-policy.sql
\ir ../../db/rollback-agent-recovery.sql
\ir ../../db/rollback-agent-settings.sql
\ir ../../db/rollback-image-engine.sql
\ir ../../db/rollback-image-studio.sql
\ir ../../db/rollback-chat-steps.sql
\ir ../../db/rollback-image-review.sql
\ir ../../db/rollback-image-template.sql
\ir ../../db/rollback-image-scope.sql
\ir ../../db/rollback-chat-usage.sql
\ir ../../db/rollback-image-failure.sql
\ir ../../db/rollback-image.sql
\ir ../../db/rollback-review.sql
INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,topic_code,rule_text,support_count)
VALUES (101,812,1,20,10,10,'合成清单',2);
\ir ../../db/migrate.sql
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.memory_version WHERE employee_id=101 AND memory_id=812 AND rule_text='合成清单')
    THEN RAISE EXCEPTION 'v3 升级丢失 v2 记忆'; END IF;
END $$;
\ir review.sql
\ir rollback-seven.sql
\ir ../../db/rollback-team-retry.sql
\ir ../../db/rollback-work-records.sql
\ir ../../db/rollback-send.sql
\ir ../../db/rollback-agent-delivery.sql
\ir ../../db/rollback-agent-cost.sql
\ir ../../db/rollback-agent-quality.sql
\ir ../../db/rollback-agent-diagnostics.sql
\ir ../../db/rollback-agent-team.sql
\ir ../../db/rollback-agent-policy.sql
\ir ../../db/rollback-agent-recovery.sql
\ir ../../db/rollback-agent-settings.sql
\ir ../../db/rollback-image-engine.sql
\ir ../../db/rollback-image-studio.sql
\ir ../../db/rollback-chat-steps.sql
\ir ../../db/rollback-image-review.sql
\ir ../../db/rollback-image-template.sql
\ir ../../db/rollback-image-scope.sql
\ir ../../db/rollback-chat-usage.sql
\ir ../../db/rollback-image-failure.sql
\ir ../../db/rollback-image.sql
BEGIN;
SET LOCAL ROLE pilot_app;
SELECT set_config('app.employee_id','102',true);
INSERT INTO app.memory_review(employee_id,event_key,session_key,auth_version,status_code,model_id,template_version)
VALUES (102,repeat('f',64),repeat('f',64),1,30,'mock',1);
COMMIT;
\ir ../../db/migrate.sql
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.memory_review WHERE employee_id=102 AND event_key=repeat('f',64))
       OR (SELECT count(*) FROM app.schema_migration) <> 27
    THEN RAISE EXCEPTION '升级丢失 v3 整理记录'; END IF;
END $$;
\echo 'PASS 安装、重入、v27 到 v1 独立回退、重装、带数据升级和隔离测试'
