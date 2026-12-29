-- 仅扩大原消息的分支序号，保留现有任务、唯一键、计费事件及 RLS。
LOCK TABLE app.agent_run,app.chat_usage,app.image_task IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '存在待核实对话或未交付任务，请先核对原单'; END IF;
    IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.image_task'::regclass
        AND conname='ck_image_task_versions' AND convalidated AND conenforced
        AND pg_get_expr(conbin,conrelid)='((auth_version > 0) AND (version_no > 0) AND (output_no = 1))')
    THEN RAISE EXCEPTION '旧版出图序号约束不匹配'; END IF;
END $$;
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_team_step, DROP CONSTRAINT ck_chat_usage_quality_step;
ALTER TABLE app.image_task DROP CONSTRAINT ck_image_task_versions;
ALTER TABLE app.image_task ADD CONSTRAINT ck_image_task_versions CHECK (
    auth_version>0 AND version_no>0 AND output_no BETWEEN 1 AND 5);
COMMENT ON COLUMN app.image_task.output_no IS '原消息内的出图序号，整数 1 至 5，默认 1，不能为空。员工、会话、事件和序号联合去重。';
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 6
        WHEN template_version=26 THEN step_no BETWEEN 1 AND 5
        WHEN template_version=27 THEN step_no=2
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 只用步骤 2 至 6，26 起草可用步骤 1 至 5，27 只用步骤 2。历史终态保留。';
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step
    CHECK (template_version<>30 OR step_no IN (2,4,5,6,7));
COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
    '最终答案校验为串行请求，仅可登记在第 2 步或第 4 至 7 步。';
COMMENT ON FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb) IS
    '按已登记用途、本人授权与有效执行权核算。同一原消息的每个出图序号最多一次提交，验收名额按旧规则限制。';
INSERT INTO app.schema_migration(version_no) VALUES (21);
