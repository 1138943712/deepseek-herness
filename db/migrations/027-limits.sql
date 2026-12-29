LOCK TABLE app.agent_run,app.chat_usage,app.agent_policy,app.agent_step_event IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
       OR EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
    THEN RAISE EXCEPTION '存在未排空的任务'; END IF;
END $$;
ALTER TABLE app.agent_policy DROP CONSTRAINT agent_policy_max_steps_check,
    ADD CONSTRAINT agent_policy_max_steps_check CHECK(max_steps BETWEEN 1 AND 32);
ALTER TABLE app.agent_step_event DROP CONSTRAINT agent_step_event_step_no_check,
    ADD CONSTRAINT agent_step_event_step_no_check CHECK(step_no BETWEEN 1 AND 32);
ALTER TABLE app.agent_run DROP CONSTRAINT ck_agent_run_step,
    ADD CONSTRAINT ck_agent_run_step CHECK(step_no BETWEEN 1 AND 32);
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_step_no,
    ADD CONSTRAINT ck_chat_usage_step_no CHECK(step_no BETWEEN 1 AND 32),
    DROP CONSTRAINT ck_chat_usage_quality_step,
    ADD CONSTRAINT ck_chat_usage_quality_step CHECK(template_version NOT IN (30,34) OR step_no BETWEEN 1 AND 32),
    DROP CONSTRAINT ck_chat_usage_team_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 11
        WHEN template_version=26 THEN step_no BETWEEN 1 AND 32
        WHEN template_version=27 THEN step_no BETWEEN 2 AND 4
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 清单处理可用步骤 2 至 11，26 起草可用步骤 1 至 32，27 风险评估可用步骤 2 至 4。每次重试独立登记，保留历史终态。';
COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
    '30 终审与 34 动态规划仍按串行请求登记，可用步骤 1 至 32。';
COMMENT ON COLUMN app.agent_policy.max_steps IS '每轮最多模型请求步数，默认 8，范围 1 至 32。';
COMMENT ON COLUMN app.agent_run.step_no IS '当前模型请求序号，从 1 到 32。重启不重置。';
COMMENT ON COLUMN app.chat_usage.step_no IS '同一原消息内的模型请求序号，从 1 到 32。默认 1，不能为空。历史记录及单次优化使用第 1 步。';
COMMENT ON COLUMN app.agent_step_event.step_no IS '任务步骤序号。外发时对应本轮模型请求序号，纯本地任务从 1 开始。范围 1 至 32，无默认值，不能为空。';
COMMENT ON COLUMN app.agent_branch.step_no IS '原批次内的模型步骤号，1 至 32，和原用量登记一一对应。';
CREATE TABLE app.agent_limits (
    config_version integer PRIMARY KEY CHECK(config_version>1),
    chat_steps smallint NOT NULL CHECK(chat_steps BETWEEN 1 AND 32),
    lookup_steps smallint NOT NULL CHECK(lookup_steps BETWEEN 1 AND 32),
    analysis_steps smallint NOT NULL CHECK(analysis_steps BETWEEN 1 AND 32),
    team_steps smallint NOT NULL CHECK(team_steps BETWEEN 1 AND 32),
    project_steps smallint NOT NULL CHECK(project_steps BETWEEN 1 AND 32)
);
ALTER TABLE app.agent_limits ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE app.agent_limits IS '管理员为各类文字任务配置的请求步数上限，按全局策略版本追加。还受总上限、时限和金额限制。';
COMMENT ON COLUMN app.agent_limits.config_version IS '全局配置版本，与管理员审计同事务递增，无默认值，不可为空。';
COMMENT ON COLUMN app.agent_limits.chat_steps IS '普通问答步数上限，1 至 32，首次配置前 3，无默认值，不可为空。';
COMMENT ON COLUMN app.agent_limits.lookup_steps IS '简单查询步数上限，1 至 32，首次配置前 6，无默认值，不可为空。';
COMMENT ON COLUMN app.agent_limits.analysis_steps IS '数据分析步数上限，1 至 32，首次配置前 12，无默认值，不可为空。';
COMMENT ON COLUMN app.agent_limits.team_steps IS '多分支协作步数上限，1 至 32，首次配置前 20，无默认值，不可为空。';
COMMENT ON COLUMN app.agent_limits.project_steps IS '项目续作步数上限，1 至 32，首次配置前 32，无默认值，不可为空。';
CREATE FUNCTION app.agent_limits_snapshot() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT jsonb_build_object('configVersion',s.config_version,'chat',coalesce(l.chat_steps,3),
        'lookup',coalesce(l.lookup_steps,6),'analysis',coalesce(l.analysis_steps,12),
        'team',coalesce(l.team_steps,20),'project',coalesce(l.project_steps,32))
    FROM app.agent_settings s LEFT JOIN app.agent_limits l ON l.config_version<=s.config_version
    WHERE s.singleton=1 ORDER BY l.config_version DESC LIMIT 1
$$;
CREATE FUNCTION app.agent_limits_save(p_id uuid,p_version integer,p_chat integer,p_lookup integer,
    p_analysis integer,p_team integer,p_project integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE hours integer;
BEGIN
    SELECT recovery_hours INTO STRICT hours FROM app.agent_settings WHERE singleton=1 FOR UPDATE;
    PERFORM 1 FROM app.agent_setting_save(p_id,hours,p_version);
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO app.agent_limits(config_version,chat_steps,lookup_steps,analysis_steps,team_steps,project_steps)
        VALUES(p_version+1,p_chat,p_lookup,p_analysis,p_team,p_project);
    RETURN app.agent_limits_snapshot();
END $$;
CREATE FUNCTION app.agent_run_limits() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT app.agent_limits_snapshot() WHERE EXISTS(
      SELECT FROM app.employee_binding WHERE employee_id=app.employee_id() AND status_code=10)
$$;
COMMENT ON FUNCTION app.agent_limits_snapshot IS '管理员读取当前分级步数上限，不含员工信息。';
COMMENT ON FUNCTION app.agent_limits_save IS '按全局版本追加分级步数，审计失败时与配置一并回滚。';
COMMENT ON FUNCTION app.agent_run_limits IS '已绑定员工的网关取得生效上限，不返回历史配置。';
REVOKE ALL ON FUNCTION app.agent_limits_snapshot(),app.agent_limits_save(uuid,integer,integer,integer,integer,integer,integer),
    app.agent_run_limits() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_limits_snapshot(),app.agent_limits_save(uuid,integer,integer,integer,integer,integer,integer)
    TO pilot_agent_admin;
GRANT EXECUTE ON FUNCTION app.agent_run_limits() TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES(27);
