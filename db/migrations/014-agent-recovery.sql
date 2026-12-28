-- 每个原始事件一个执行点，所有历史模型步骤仍由 chat_usage 独立去重。
CREATE TABLE app.agent_run (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    marker uuid NOT NULL,
    auth_version integer NOT NULL,
    memory_revision text NOT NULL,
    input_hash text NOT NULL,
    stage_code smallint NOT NULL,
    step_no smallint NOT NULL,
    budget_ms integer NOT NULL,
    execution_id uuid,
    lease_until timestamptz,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    recover_until timestamptz NOT NULL,
    resumed_at timestamptz,
    config_version integer NOT NULL,
    checkpoint bytea,
    progress jsonb NOT NULL DEFAULT '[]',
    CONSTRAINT pk_agent_run PRIMARY KEY(employee_id,event_key),
    CONSTRAINT uq_agent_run_marker UNIQUE(employee_id,marker),
    CONSTRAINT fk_agent_run_event FOREIGN KEY(employee_id,event_key) REFERENCES app.memory_event(employee_id,event_key),
    CONSTRAINT ck_agent_run_stage CHECK(stage_code IN (10,20,30,40,50,60,70,80)),
    CONSTRAINT ck_agent_run_step CHECK(step_no BETWEEN 1 AND 5),
    CONSTRAINT ck_agent_run_budget CHECK(budget_ms BETWEEN 0 AND 50000),
    CONSTRAINT ck_agent_run_version CHECK(auth_version>0 AND config_version>0),
    CONSTRAINT ck_agent_run_hash CHECK(memory_revision ~ '^[a-f0-9]{64}$' AND input_hash ~ '^[a-f0-9]{64}$'),
    CONSTRAINT ck_agent_run_progress CHECK(jsonb_typeof(progress)='array' AND jsonb_array_length(progress)<=24),
    CONSTRAINT ck_agent_run_data CHECK(
        (stage_code IN (10,20,30))=(checkpoint IS NOT NULL) AND octet_length(checkpoint)<=262144
        OR stage_code NOT IN (10,20,30) AND checkpoint IS NULL),
    CONSTRAINT ck_agent_run_claim CHECK((stage_code IN (10,20))=(execution_id IS NOT NULL)
      AND (execution_id IS NULL)=(lease_until IS NULL))
);
COMMENT ON TABLE app.agent_run IS '每个员工原始消息唯一的可恢复任务，仅存受保护的临时断点和交付状态。';
COMMENT ON COLUMN app.agent_run.employee_id IS '员工编号，来自已核验的实例绑定。';
COMMENT ON COLUMN app.agent_run.event_key IS '本人原消息摘要，与记忆事件和每步计量关联。';
COMMENT ON COLUMN app.agent_run.marker IS '工作区原轮随机标识，同员工内唯一，不作为授权凭据。';
COMMENT ON COLUMN app.agent_run.auth_version IS '开始时的员工授权版本，停用或重新启用后失效。';
COMMENT ON COLUMN app.agent_run.memory_revision IS '本人生效记忆版本集合摘要，变化后禁止继续。';
COMMENT ON COLUMN app.agent_run.input_hash IS '受信原消息及输入内容摘要，重启后与工作区原文核对。';
COMMENT ON COLUMN app.agent_run.stage_code IS '任务阶段。10=待执行，20=已登记请求，30=待交付，40=已交付，50=已取消，60=待核实，70=已过期，80=已失效。无默认值，不能为空。';
COMMENT ON COLUMN app.agent_run.step_no IS '当前模型请求序号，从 1 到 5。重启不重置。';
COMMENT ON COLUMN app.agent_run.budget_ms IS '剩余执行预算，毫秒，初始 50000。停机不扣减。';
COMMENT ON COLUMN app.agent_run.execution_id IS '当前执行权随机标识，默认 NULL 表示无执行者。';
COMMENT ON COLUMN app.agent_run.lease_until IS '当前执行权截止时刻，含时区。默认 NULL 表示无执行者。';
COMMENT ON COLUMN app.agent_run.changed_at IS '最近一次可靠进度时间，含时区，默认当前时间。';
COMMENT ON COLUMN app.agent_run.recover_until IS '自动恢复截止时刻，含时区。第一次中断后不再延长。';
COMMENT ON COLUMN app.agent_run.resumed_at IS '首次恢复领取时间，含时区，默认 NULL 表示从未接管。';
COMMENT ON COLUMN app.agent_run.config_version IS '计算截止时间采用的全局恢复设置版本。';
COMMENT ON COLUMN app.agent_run.checkpoint IS '加密的工具调用及版本引用或待交付答复，默认 NULL，结束、撤权或过期时清空。';
COMMENT ON COLUMN app.agent_run.progress IS '本轮已完成的工具进度，仅存步骤种类、数量或序号，默认空数组。';
CREATE INDEX idx_agent_run_pending ON app.agent_run(employee_id,lease_until) WHERE stage_code IN (10,20,30);
COMMENT ON INDEX app.idx_agent_run_pending IS '按本人查询待领取任务和需要清理的断点。';
ALTER TABLE app.agent_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY agent_owner ON app.agent_run TO pilot_app
    USING (employee_id=app.employee_id() AND app.binding_active(auth_version))
    WITH CHECK (employee_id=app.employee_id() AND app.binding_active(auth_version));
GRANT SELECT,INSERT ON app.agent_run TO pilot_app;
GRANT UPDATE(stage_code,step_no,budget_ms,execution_id,lease_until,changed_at,recover_until,resumed_at,
             config_version,checkpoint,progress) ON app.agent_run TO pilot_app;

-- 即使员工已停用、正常 RLS 看不见旧任务，也要在原事务清理旧版本派生数据。
CREATE FUNCTION app.invalidate_agent_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    UPDATE app.agent_run SET stage_code=80,checkpoint=NULL,execution_id=NULL,lease_until=NULL,
        changed_at=clock_timestamp()
      WHERE employee_id=CASE WHEN TG_OP='DELETE' THEN OLD.employee_id ELSE NEW.employee_id END
        AND stage_code IN (10,20,30);
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.invalidate_agent_runs() FROM PUBLIC;
CREATE TRIGGER agent_binding_changed AFTER UPDATE OF auth_version,status_code ON app.employee_binding
    FOR EACH ROW WHEN (OLD.auth_version<>NEW.auth_version OR OLD.status_code<>NEW.status_code)
    EXECUTE FUNCTION app.invalidate_agent_runs();
CREATE TRIGGER agent_memory_added AFTER INSERT ON app.memory_version
    FOR EACH ROW WHEN (NEW.status_code=20) EXECUTE FUNCTION app.invalidate_agent_runs();
CREATE TRIGGER agent_memory_removed AFTER DELETE ON app.memory_version
    FOR EACH ROW WHEN (OLD.status_code=20) EXECUTE FUNCTION app.invalidate_agent_runs();
CREATE TRIGGER agent_memory_changed AFTER UPDATE ON app.memory_version
    FOR EACH ROW WHEN ((OLD.status_code=20 OR NEW.status_code=20)
      AND (OLD.status_code<>NEW.status_code OR OLD.rule_text<>NEW.rule_text OR OLD.version_no<>NEW.version_no))
    EXECUTE FUNCTION app.invalidate_agent_runs();
INSERT INTO app.schema_migration(version_no) VALUES (14);
