\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 20)<>20
       OR EXISTS (SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 21)
    THEN RAISE EXCEPTION '只支持 pilot 的 PostgreSQL 18 v21 到 v20 回退'; END IF;
END $$;
SELECT EXISTS (SELECT 1 FROM app.schema_migration WHERE version_no=21) AS installed_send \gset
\if :installed_send
    SET LOCAL ROLE pilot_owner;
    LOCK TABLE app.agent_run,app.chat_usage,app.image_task IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
        IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
           OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
        THEN RAISE EXCEPTION '存在待核实对话或未交付任务，请先核对原单'; END IF;
        IF EXISTS(SELECT FROM app.image_task WHERE output_no>1)
           OR EXISTS(SELECT FROM app.chat_usage WHERE template_version=30 AND step_no>4)
        THEN RAISE EXCEPTION '已有多图或扩展终审记录，请保留 v21 数据并前向修复'; END IF;
    END $$;
    ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_team_step, DROP CONSTRAINT ck_chat_usage_quality_step;
    ALTER TABLE app.image_task DROP CONSTRAINT ck_image_task_versions;
    ALTER TABLE app.image_task ADD CONSTRAINT ck_image_task_versions CHECK (
        auth_version>0 AND version_no>0 AND output_no=1);
    COMMENT ON COLUMN app.image_task.output_no IS '本次出图序号，试点默认且仅允许第 1 张。';
    ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
        status_code<>10 OR CASE
            WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 6
            WHEN template_version=26 THEN step_no=1
            WHEN template_version=27 THEN step_no=2
            ELSE true END);
    COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
        '仅限制待核实请求。22/23/24 只用步骤 2 至 6，26 只用步骤 1，27 只用步骤 2。历史终态保留。';
    ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step
        CHECK (template_version<>30 OR step_no IN (2,4));
    COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
        '最终答案校验为串行请求，仅可登记在第 2 或第 4 步。';
    COMMENT ON FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb) IS
    '按已登记用途、本人授权与有效执行权核算。同一原消息最多一次提交，验收名额按旧规则限制。';
    DELETE FROM app.schema_migration WHERE version_no=21;
\endif
COMMIT;
