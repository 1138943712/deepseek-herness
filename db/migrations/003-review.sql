-- 由 migrate.sql 的同一事务加载。整理任务只保存已经过本地筛选的候选，业务层逐字段验证内容。
CREATE FUNCTION app.valid_review_candidates(candidates jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
    SELECT CASE WHEN jsonb_typeof(candidates) = 'array' THEN
        jsonb_array_length(candidates) BETWEEN 1 AND 16 AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(candidates) AS item(value)
            WHERE jsonb_typeof(item.value) <> 'object' OR item.value = '{}'::jsonb
        ) ELSE false END
$$;
COMMENT ON FUNCTION app.valid_review_candidates IS '验证整理候选数组长度和元素结构，内容许可由本地过滤和应用契约验证。';

CREATE TABLE app.memory_review (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    session_key text NOT NULL,
    auth_version integer NOT NULL,
    status_code smallint NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    payload jsonb,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    model_id text NOT NULL,
    template_version integer NOT NULL,
    CONSTRAINT pk_memory_review PRIMARY KEY (employee_id, event_key),
    CONSTRAINT fk_memory_review_employee FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT ck_memory_review_event CHECK (event_key ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_memory_review_session CHECK (session_key ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_memory_review_versions CHECK (auth_version > 0 AND template_version > 0),
    CONSTRAINT ck_memory_review_status_code CHECK (status_code IN (10, 20, 30, 40, 50, 60)),
    CONSTRAINT ck_memory_review_attempts CHECK (attempts BETWEEN 0 AND 3),
    CONSTRAINT ck_memory_review_model CHECK (model_id ~ '[^[:space:]]'),
    CONSTRAINT ck_memory_review_lease CHECK ((status_code=20) = (lease_until IS NOT NULL)),
    CONSTRAINT ck_memory_review_payload CHECK ((
        (status_code IN (10,20) AND payload IS NOT NULL AND app.valid_review_candidates(payload))
        OR (status_code IN (30,40,50,60) AND payload IS NULL)
    ) IS TRUE)
);
COMMENT ON TABLE app.memory_review IS '员工输入的一次持久整理任务，终态只保留去重与执行信息。';
COMMENT ON COLUMN app.memory_review.employee_id IS '任务所属员工编号，来自认证后的工作区绑定。';
COMMENT ON COLUMN app.memory_review.event_key IS '原输入的稳定事件摘要，64 位小写十六进制。同一员工不可重复登记。';
COMMENT ON COLUMN app.memory_review.session_key IS '原始会话摘要，64 位小写十六进制。';
COMMENT ON COLUMN app.memory_review.auth_version IS '登记时的授权版本，撤权后不得继续处理。';
COMMENT ON COLUMN app.memory_review.status_code IS '整理状态。10=待处理，20=处理中，30=完成，40=已跳过，50=失败，60=已取消。无默认值，不能为空。';
COMMENT ON COLUMN app.memory_review.attempts IS '已登记的尝试次数，默认 0，最多 3 次，包含首次。';
COMMENT ON COLUMN app.memory_review.payload IS '本地过滤后的合法候选对象数组，1 至 16 项。默认 NULL，仅终态允许且必须为 NULL。';
COMMENT ON COLUMN app.memory_review.lease_until IS '处理租约截止时间，含时区。默认 NULL，仅处理中必须非空。';
COMMENT ON COLUMN app.memory_review.created_at IS '登记时间，默认数据库当前时间，含时区。';
COMMENT ON COLUMN app.memory_review.model_id IS '实际使用的外部整理模型标识。';
COMMENT ON COLUMN app.memory_review.template_version IS '登记时的整理模板版本号，正整数。';
COMMENT ON CONSTRAINT ck_memory_review_payload ON app.memory_review IS '终态清空所有候选，非终态禁止空数组、非对象和空对象。';
CREATE INDEX idx_memory_review_pending ON app.memory_review(employee_id,created_at,event_key)
    WHERE status_code IN (10,20);

CREATE TABLE app.memory_usage (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    attempt_no integer NOT NULL,
    input_tokens integer,
    output_tokens integer,
    cost numeric,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_memory_usage PRIMARY KEY (employee_id,event_key,attempt_no),
    CONSTRAINT fk_memory_usage_review FOREIGN KEY (employee_id,event_key)
        REFERENCES app.memory_review(employee_id,event_key),
    CONSTRAINT ck_memory_usage_attempt CHECK (attempt_no BETWEEN 1 AND 3),
    CONSTRAINT ck_memory_usage_tokens CHECK (input_tokens >= 0 AND output_tokens >= 0),
    CONSTRAINT ck_memory_usage_cost CHECK (cost >= 0 AND cost < 'Infinity'::numeric)
);
COMMENT ON TABLE app.memory_usage IS '一次整理任务的每次模型尝试各一行，保留实际用量与费用。';
COMMENT ON COLUMN app.memory_usage.employee_id IS '计量所属员工编号，须与整理任务一致。';
COMMENT ON COLUMN app.memory_usage.event_key IS '整理任务原始事件摘要，按员工联合关联。';
COMMENT ON COLUMN app.memory_usage.attempt_no IS '本次调用的尝试序号，从 1 开始，最多 3。';
COMMENT ON COLUMN app.memory_usage.input_tokens IS '服务商返回的输入 token 数，默认 NULL 表示未知，实际为零时写 0。';
COMMENT ON COLUMN app.memory_usage.output_tokens IS '服务商返回的输出 token 数，默认 NULL 表示未知，实际为零时写 0。';
COMMENT ON COLUMN app.memory_usage.cost IS '实际费用，单位人民币元。默认 NULL 表示未知，明确免费时写 0。';
COMMENT ON COLUMN app.memory_usage.created_at IS '尝试登记时间，默认数据库当前时间，含时区。';
CREATE INDEX idx_memory_usage_time ON app.memory_usage(employee_id,created_at);

ALTER TABLE app.memory_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.memory_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY memory_owner ON app.memory_review TO pilot_app
    USING (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code=10))
    WITH CHECK (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code=10
        AND b.auth_version=memory_review.auth_version));
CREATE POLICY memory_owner ON app.memory_usage TO pilot_app
    USING (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code=10))
    WITH CHECK (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code=10));

CREATE FUNCTION app.guard_memory_review() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- 与停用互斥。登记在先将被停用触发器取消，停用在先则禁止登记。
        IF NEW.employee_id IS DISTINCT FROM app.employee_id() OR NOT app.binding_active(NEW.auth_version) THEN
            RAISE EXCEPTION '整理任务授权失效' USING ERRCODE='42501';
        END IF;
    ELSIF OLD.status_code IN (30,40,50,60) OR NEW.attempts < OLD.attempts THEN
        RAISE EXCEPTION '整理任务已终止或尝试次数回退' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER memory_review_guard BEFORE INSERT OR UPDATE ON app.memory_review
    FOR EACH ROW EXECUTE FUNCTION app.guard_memory_review();

CREATE FUNCTION app.cancel_memory_reviews() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE app.memory_review SET status_code=60, payload=NULL, lease_until=NULL
    WHERE employee_id=NEW.employee_id AND status_code IN (10,20);
    RETURN NULL;
END $$;
CREATE TRIGGER employee_binding_cancel_reviews AFTER UPDATE OF status_code ON app.employee_binding
    FOR EACH ROW WHEN (OLD.status_code IS DISTINCT FROM NEW.status_code AND NEW.status_code=20)
    EXECUTE FUNCTION app.cancel_memory_reviews();

REVOKE ALL ON FUNCTION app.valid_review_candidates(jsonb), app.guard_memory_review(),
    app.cancel_memory_reviews() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.valid_review_candidates(jsonb) TO pilot_app;
GRANT SELECT, INSERT ON app.memory_review, app.memory_usage TO pilot_app;
GRANT UPDATE (status_code,attempts,payload,lease_until) ON app.memory_review TO pilot_app;
GRANT UPDATE (input_tokens,output_tokens,cost) ON app.memory_usage TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (3);
