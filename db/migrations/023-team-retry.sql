-- 放宽新登记的步骤号。模板 22～24 仍给独立复核预留最后一步，27 保留风险评估原角色。
LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
    IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
        AND conname='ck_chat_usage_team_step' AND convalidated AND conenforced
        AND obj_description(oid,'pg_constraint')='仅限制待核实请求。22/23/24 只用步骤 2 至 6，26 起草可用步骤 1 至 12，27 只用步骤 2。历史终态保留。'
        AND regexp_replace(pg_get_expr(conbin,conrelid),'\s+',' ','g')='((status_code <> 10) OR CASE WHEN ((template_version >= 22) AND (template_version <= 24)) THEN ((step_no >= 2) AND (step_no <= 6)) WHEN (template_version = 26) THEN ((step_no >= 1) AND (step_no <= 12)) WHEN (template_version = 27) THEN (step_no = 2) ELSE true END)')
    THEN RAISE EXCEPTION '原协作步骤约束或注释不匹配'; END IF;
END $$;
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_team_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 11
        WHEN template_version=26 THEN step_no BETWEEN 1 AND 12
        WHEN template_version=27 THEN step_no BETWEEN 2 AND 4
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 清单处理可用步骤 2 至 11，26 起草可用步骤 1 至 12，27 风险评估可用步骤 2 至 4。每次重试独立登记，保留历史终态。';
INSERT INTO app.schema_migration(version_no) VALUES (23);
