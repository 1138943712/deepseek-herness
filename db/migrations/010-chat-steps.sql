-- 一条原消息可触发多轮模型请求。历史记录和省略步骤的旧入口都归入第一步。
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app.chat_usage'::regclass
        AND conname='pk_chat_usage' AND pg_get_constraintdef(oid)='PRIMARY KEY (employee_id, event_key)')
    THEN RAISE EXCEPTION '对话用量旧主键不匹配'; END IF;
END $$;
ALTER TABLE app.chat_usage
    ADD COLUMN step_no smallint NOT NULL DEFAULT 1,
    ADD CONSTRAINT ck_chat_usage_step_no CHECK (step_no BETWEEN 1 AND 5),
    DROP CONSTRAINT pk_chat_usage,
    ADD CONSTRAINT pk_chat_usage PRIMARY KEY (employee_id,event_key,step_no);
COMMENT ON TABLE app.chat_usage IS '每行是员工一次对话或图片描述优化的模型请求，按原消息及请求步骤逐笔登记与结算。';
COMMENT ON COLUMN app.chat_usage.step_no IS '同一原消息内的模型请求序号，从 1 到 5。默认 1，不能为空。历史记录及单次优化使用第 1 步。';
CREATE UNIQUE INDEX ux_chat_usage_pending ON app.chat_usage(employee_id,event_key) WHERE status_code=10;
COMMENT ON INDEX app.ux_chat_usage_pending IS '同一员工、原消息最多一笔待核实登记，上一笔结算后才可登记下一步。';
GRANT INSERT (step_no) ON app.chat_usage TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (10);
