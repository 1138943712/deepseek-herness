-- 全局配置不含任何员工字段。受信任务在本人事务内读取，网页只能由本机独立管理入口操作。
CREATE TABLE app.agent_settings (
    singleton integer DEFAULT 1 CONSTRAINT pk_agent_settings PRIMARY KEY,
    recovery_hours integer NOT NULL DEFAULT 24,
    config_version integer NOT NULL DEFAULT 1,
    CONSTRAINT ck_agent_settings_key CHECK (singleton=1),
    CONSTRAINT ck_agent_settings_hours CHECK (recovery_hours BETWEEN 1 AND 168),
    CONSTRAINT ck_agent_settings_version CHECK (config_version>0)
);
COMMENT ON TABLE app.agent_settings IS '唯一一行全局 Agent 恢复策略，不含账号、私有任务和凭据。';
COMMENT ON COLUMN app.agent_settings.singleton IS '单行主键，恒为 1，默认为 1。';
COMMENT ON COLUMN app.agent_settings.recovery_hours IS '首次中断后可自动继续的整小时数，默认 24，允许 1 至 168。';
COMMENT ON COLUMN app.agent_settings.config_version IS '全局配置的乐观锁版本，从 1 起每次保存加一。';
INSERT INTO app.agent_settings DEFAULT VALUES;
ALTER TABLE app.agent_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY agent_runtime ON app.agent_settings FOR SELECT TO pilot_app
    USING (EXISTS (SELECT 1 FROM app.employee_binding
                    WHERE employee_id=app.employee_id() AND status_code=10));
GRANT SELECT ON app.agent_settings TO pilot_app;

-- 管理员没有员工身份，不能借用员工审计记录中的 employee_id。
CREATE TABLE app.agent_admin_audit (
    request_id uuid CONSTRAINT pk_agent_admin_audit PRIMARY KEY,
    principal text NOT NULL DEFAULT 'admin',
    executor name NOT NULL DEFAULT session_user,
    audit_action_code smallint NOT NULL,
    audit_outcome_code smallint NOT NULL,
    reason_code integer,
    prior_hours integer,
    recovery_hours integer,
    config_version integer,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT ck_agent_admin_principal CHECK (principal='admin'),
    CONSTRAINT ck_agent_admin_action CHECK (audit_action_code IN (10,20,90)),
    CONSTRAINT ck_agent_admin_outcome CHECK (audit_outcome_code IN (10,20,30)),
    CONSTRAINT ck_agent_admin_reason CHECK (reason_code IN (40001,40101,40301,40902,42901,50301)),
    CONSTRAINT ck_agent_admin_result CHECK ((audit_outcome_code=10)=(reason_code IS NULL)),
    CONSTRAINT ck_agent_admin_change CHECK ((
        CASE WHEN audit_action_code=90 AND audit_outcome_code=10
            THEN prior_hours BETWEEN 1 AND 168 AND recovery_hours BETWEEN 1 AND 168 AND config_version>1
            ELSE prior_hours IS NULL AND recovery_hours IS NULL AND config_version IS NULL END
    ) IS TRUE)
);
ALTER TABLE app.agent_admin_audit ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE app.agent_admin_audit IS '独立管理员每次登录、退出、权限拒绝或全局恢复策略变更的只追加审计，运行角色无直接读写权。';
COMMENT ON COLUMN app.agent_admin_audit.request_id IS '入口生成的请求标识，每次操作唯一。';
COMMENT ON COLUMN app.agent_admin_audit.principal IS '管理主体登录名，固定为 admin，无员工身份。';
COMMENT ON COLUMN app.agent_admin_audit.executor IS '数据库连接身份，默认实际登录角色。';
COMMENT ON COLUMN app.agent_admin_audit.audit_action_code IS '审计动作。10=登录，20=退出，90=运维变更。必填，无默认值。';
COMMENT ON COLUMN app.agent_admin_audit.audit_outcome_code IS '审计结果。10=成功，20=拒绝，30=异常。必填，无默认值。';
COMMENT ON COLUMN app.agent_admin_audit.reason_code IS '原因。40001=字段错误或缺失，40101=未登录或登录过期，40301=当前账号无此功能权限，40902=编辑版本过期，42901=操作过频，50301=服务暂不可用。默认 NULL 表示成功。';
COMMENT ON COLUMN app.agent_admin_audit.prior_hours IS '成功变更前的恢复时长，单位小时。非变更或未成功时默认 NULL。';
COMMENT ON COLUMN app.agent_admin_audit.recovery_hours IS '成功变更后的恢复时长，单位小时。非变更或未成功时默认 NULL。';
COMMENT ON COLUMN app.agent_admin_audit.config_version IS '成功变更后的版本，旧版本为前一号。其余情况默认 NULL。';
COMMENT ON COLUMN app.agent_admin_audit.occurred_at IS '操作时间，带时区，默认数据库当前时刻。';

CREATE FUNCTION app.agent_admin_event(p_request uuid,p_action integer,p_result integer,p_reason integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF p_action=90 AND p_result=10 THEN RAISE EXCEPTION '成功变更必须与配置一起登记'; END IF;
    INSERT INTO app.agent_admin_audit(request_id,audit_action_code,audit_outcome_code,reason_code)
        VALUES (p_request,p_action,p_result,p_reason);
END $$;
CREATE FUNCTION app.agent_setting_snapshot() RETURNS TABLE(recovery_hours integer,config_version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT s.recovery_hours,s.config_version FROM app.agent_settings s WHERE singleton=1
$$;
CREATE FUNCTION app.agent_setting_save(p_request uuid,p_hours integer,p_version integer)
RETURNS TABLE(recovery_hours integer,config_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior app.agent_settings%ROWTYPE;
BEGIN
    SELECT s.* INTO STRICT prior FROM app.agent_settings s WHERE singleton=1 FOR UPDATE;
    IF prior.config_version IS DISTINCT FROM p_version THEN
        PERFORM app.agent_admin_event(p_request,90,20,40902);
        RETURN;
    END IF;
    UPDATE app.agent_settings s SET recovery_hours=p_hours, config_version=s.config_version+1
        WHERE singleton=1 AND s.config_version=p_version;
    IF NOT FOUND THEN RAISE EXCEPTION '配置已变更'; END IF;
    INSERT INTO app.agent_admin_audit(request_id,audit_action_code,audit_outcome_code,prior_hours,recovery_hours,config_version)
        VALUES (p_request,90,10,prior.recovery_hours,p_hours,p_version+1);
    RETURN QUERY SELECT p_hours,p_version+1;
END $$;
COMMENT ON FUNCTION app.agent_admin_event IS '登记管理员认证或操作拒绝。成功修改只能由保存函数登记。';
COMMENT ON FUNCTION app.agent_setting_snapshot IS '仅读取当前断点恢复时长和配置版本。';
COMMENT ON FUNCTION app.agent_setting_save IS '按预期版本修改全局时长，审计失败一起回滚。版本冲突只登记拒绝并返回空集。';
REVOKE ALL ON FUNCTION app.agent_admin_event(uuid,integer,integer,integer),
    app.agent_setting_snapshot(),app.agent_setting_save(uuid,integer,integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO pilot_agent_admin;
GRANT EXECUTE ON FUNCTION app.agent_admin_event(uuid,integer,integer,integer),
    app.agent_setting_snapshot(),app.agent_setting_save(uuid,integer,integer) TO pilot_agent_admin;
INSERT INTO app.schema_migration(version_no) VALUES (13);
