-- 登记在外发之前提交，收到结果后另开短事务。唯一键只允许一次尝试，不保存对话正文。
CREATE TABLE app.chat_usage (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    model_id text NOT NULL,
    template_version integer NOT NULL,
    status_code smallint NOT NULL,
    input_tokens integer,
    output_tokens integer,
    cost numeric(20,10),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_chat_usage PRIMARY KEY (employee_id, event_key),
    CONSTRAINT fk_chat_usage_event FOREIGN KEY (employee_id, event_key)
        REFERENCES app.memory_event(employee_id, event_key),
    CONSTRAINT ck_chat_usage_model CHECK (model_id = 'deepseek-flash'),
    CONSTRAINT ck_chat_usage_template CHECK (template_version > 0),
    CONSTRAINT ck_chat_usage_status_code CHECK (status_code IN (10, 20, 30)),
    CONSTRAINT ck_chat_usage_tokens CHECK (input_tokens >= 0 AND output_tokens >= 0),
    CONSTRAINT ck_chat_usage_cost CHECK (cost >= 0 AND cost < 'Infinity'::numeric),
    CONSTRAINT ck_chat_usage_pending CHECK (status_code <> 10 OR
        (input_tokens IS NULL AND output_tokens IS NULL AND cost IS NULL))
);
COMMENT ON TABLE app.chat_usage IS '每名员工的每个普通对话事件最多一笔真实模型尝试，与记忆整理及生图独立计量。';
COMMENT ON COLUMN app.chat_usage.employee_id IS '员工编号，取自已认证的工作区绑定。';
COMMENT ON COLUMN app.chat_usage.event_key IS '原消息事件摘要，关联本人的永久去重收据。';
COMMENT ON COLUMN app.chat_usage.model_id IS '发送给对话服务商的外部模型标识。';
COMMENT ON COLUMN app.chat_usage.template_version IS '外发时采用的对话模板版本号，正整数。';
COMMENT ON COLUMN app.chat_usage.status_code IS '普通对话调用状态。10=已登记待核实，20=已完成，30=失败或结果不明。无默认值，不能为空。';
COMMENT ON COLUMN app.chat_usage.input_tokens IS '输入 token 数，默认 NULL 表示未知，明确零用量才写 0。';
COMMENT ON COLUMN app.chat_usage.output_tokens IS '输出 token 数，默认 NULL 表示未知，明确零用量才写 0。';
COMMENT ON COLUMN app.chat_usage.cost IS '实际费用，单位人民币元。默认 NULL 表示未知，确认免费才写 0。';
COMMENT ON COLUMN app.chat_usage.created_at IS '外发登记时间，含时区，默认数据库当前时间，按上海时区统计。';
COMMENT ON CONSTRAINT ck_chat_usage_pending ON app.chat_usage IS '未完成核对时用量和费用保持未知，不得用 0 填充。';

ALTER TABLE app.chat_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_owner ON app.chat_usage TO pilot_app
    USING (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code = 10))
    WITH CHECK (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code = 10));
-- 限制性策略必须与归属策略同时满足。已完成或失败的行仍可读，但不能再更新。
CREATE POLICY chat_register ON app.chat_usage AS RESTRICTIVE FOR INSERT TO pilot_app
    WITH CHECK (status_code = 10);
CREATE POLICY chat_settle ON app.chat_usage AS RESTRICTIVE FOR UPDATE TO pilot_app
    USING (status_code = 10) WITH CHECK (status_code IN (20, 30));
GRANT SELECT ON app.chat_usage TO pilot_app;
GRANT INSERT (employee_id,event_key,model_id,template_version,status_code) ON app.chat_usage TO pilot_app;
GRANT UPDATE (status_code,input_tokens,output_tokens) ON app.chat_usage TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (6);
