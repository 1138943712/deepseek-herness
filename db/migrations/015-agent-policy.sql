-- 已有断点、交付记录和账本保持原值。新增短期来源只存加密的消息坐标、摘要。
ALTER TABLE app.agent_run
    DROP CONSTRAINT ck_agent_run_step, DROP CONSTRAINT ck_agent_run_budget, DROP CONSTRAINT ck_agent_run_progress,
    ADD CONSTRAINT ck_agent_run_step CHECK(step_no BETWEEN 1 AND 12),
    ADD CONSTRAINT ck_agent_run_budget CHECK(budget_ms BETWEEN 0 AND 180000),
    ADD CONSTRAINT ck_agent_run_progress CHECK(jsonb_typeof(progress)='array' AND jsonb_array_length(progress)<=64),
    ADD COLUMN task_sources bytea,
    ADD CONSTRAINT ck_agent_run_sources CHECK(octet_length(task_sources) BETWEEN 1 AND 16384);
COMMENT ON COLUMN app.agent_run.step_no IS '当前模型请求序号，从 1 到 12。重启不重置。';
COMMENT ON COLUMN app.agent_run.budget_ms IS '剩余执行预算，毫秒，不超过 180000，停机不扣减。';
COMMENT ON COLUMN app.agent_run.task_sources IS '本人会话内消息坐标和摘要的密文，最多 16384 字节，30 分钟内可用，默认 NULL 表示无来源或已清理。';
GRANT UPDATE(task_sources) ON app.agent_run TO pilot_app;
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_step_no,
    ADD CONSTRAINT ck_chat_usage_step_no CHECK(step_no BETWEEN 1 AND 12);
COMMENT ON COLUMN app.chat_usage.step_no IS '同一原消息内的模型请求序号，从 1 到 12。默认 1，不能为空。历史记录及单次优化使用第 1 步。';

CREATE OR REPLACE FUNCTION app.invalidate_agent_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE subject bigint:=CASE WHEN TG_OP='DELETE' THEN OLD.employee_id ELSE NEW.employee_id END;
BEGIN
    UPDATE app.agent_run SET stage_code=80,checkpoint=NULL,execution_id=NULL,lease_until=NULL,
        changed_at=clock_timestamp(),task_sources=NULL
      WHERE employee_id=subject AND stage_code IN (10,20,30);
    UPDATE app.agent_run SET task_sources=NULL WHERE employee_id=subject AND task_sources IS NOT NULL;
    RETURN NULL;
END $$;

-- 保留变更版本，可与管理员审计按版本核对。旧版只改时长时沿用该版本之前最近的策略。
CREATE TABLE app.agent_policy (
    config_version integer CONSTRAINT pk_agent_policy PRIMARY KEY CHECK(config_version>0),
    max_steps smallint NOT NULL DEFAULT 8 CHECK(max_steps BETWEEN 1 AND 12),
    budget_ms integer NOT NULL DEFAULT 90000 CHECK(budget_ms BETWEEN 5000 AND 180000),
    request_timeout_ms integer NOT NULL DEFAULT 45000 CHECK(request_timeout_ms BETWEEN 1000 AND 90000 AND request_timeout_ms<=budget_ms),
    max_tokens integer NOT NULL DEFAULT 4096 CHECK(max_tokens BETWEEN 256 AND 8192),
    max_corrections smallint NOT NULL DEFAULT 1 CHECK(max_corrections BETWEEN 0 AND 1),
    max_replans smallint NOT NULL DEFAULT 2 CHECK(max_replans BETWEEN 0 AND 2),
    read_retries smallint NOT NULL DEFAULT 2 CHECK(read_retries BETWEEN 0 AND 2),
    memory_enabled boolean NOT NULL DEFAULT true,
    disabled_tools smallint[] NOT NULL DEFAULT '{}',
    CONSTRAINT ck_agent_disabled_tools CHECK(cardinality(disabled_tools)<=12 AND
      (cardinality(disabled_tools)=0 OR (array_ndims(disabled_tools)=1 AND array_lower(disabled_tools,1)=1)) AND
      disabled_tools <@ ARRAY[10,20,30,40,50,60,70,80,90,100,110,120]::smallint[])
);
ALTER TABLE app.agent_policy ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE app.agent_policy IS '版本化全局执行策略，只能由管理事务追加，旧版仅改时长沿用最近一版。';
COMMENT ON COLUMN app.agent_policy.config_version IS '对应管理配置提交版本，迁移时沿用生效版本，后续与审计的成功版本一致。';
COMMENT ON COLUMN app.agent_policy.max_steps IS '每轮最多模型请求步数，默认 8，范围 1 至 12。';
COMMENT ON COLUMN app.agent_policy.budget_ms IS '整轮预算，毫秒，默认 90000，范围 5000 至 180000。';
COMMENT ON COLUMN app.agent_policy.request_timeout_ms IS '单次请求超时，毫秒，默认 45000，范围 1000 至 90000 且不超过整轮预算。';
COMMENT ON COLUMN app.agent_policy.max_tokens IS '单次最大输出 token 数，默认 4096，范围 256 至 8192。';
COMMENT ON COLUMN app.agent_policy.max_corrections IS '最多纠错次数，默认 1，范围 0 至 1。';
COMMENT ON COLUMN app.agent_policy.max_replans IS '最多重新规划次数，默认 2，范围 0 至 2。';
COMMENT ON COLUMN app.agent_policy.read_retries IS '只读工具最多重试次数，默认 2，范围 0 至 2。';
COMMENT ON COLUMN app.agent_policy.memory_enabled IS '是否允许自主检索个人记忆，默认允许，不新增任意访问权。';
COMMENT ON COLUMN app.agent_policy.disabled_tools IS '禁用工具。10=列出个人偏好，20=查看偏好详情，30=列出最近图片，40=查看图片状态，50=数值计算，60=数据汇总，70=数据对比，80=查找重复，90=排序筛选，100=读取任务上下文，110=核验结果，120=生成表格。默认空数组，不能为空。';
INSERT INTO app.agent_policy(config_version) SELECT config_version FROM app.agent_settings WHERE singleton=1;

CREATE TABLE app.agent_step_event (
    employee_id bigint NOT NULL DEFAULT app.employee_id(),
    event_key text NOT NULL,
    event_id uuid NOT NULL DEFAULT gen_random_uuid(),
    step_no smallint NOT NULL CHECK(step_no BETWEEN 1 AND 12),
    kind_code smallint NOT NULL,
    tool_code smallint,
    elapsed_ms integer CHECK(elapsed_ms>=0),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_agent_step_event PRIMARY KEY(employee_id,event_id),
    CONSTRAINT fk_agent_step_event FOREIGN KEY(employee_id,event_key) REFERENCES app.memory_event(employee_id,event_key),
    CONSTRAINT ck_agent_step_kind CHECK(kind_code IN (10,20,30,40,50,60,70,80,90,100,110,120,130,140,150,160)),
    CONSTRAINT ck_agent_step_tool CHECK(tool_code IN (10,20,30,40,50,60,70,80,90,100,110,120))
);
COMMENT ON TABLE app.agent_step_event IS '员工任务的只追加步骤记录，仅存固定编码和耗时，不含原文、参数、结果与错误详情。';
COMMENT ON COLUMN app.agent_step_event.employee_id IS '员工编号，默认取当前可信员工绑定。';
COMMENT ON COLUMN app.agent_step_event.event_key IS '本人原始消息事件摘要，与永久去重收据关联。';
COMMENT ON COLUMN app.agent_step_event.event_id IS '随机步骤事件编号，默认数据库生成；同一模型请求可执行多个工具。';
COMMENT ON COLUMN app.agent_step_event.step_no IS '本次模型请求序号，范围 1 至 12，不能为空。';
COMMENT ON COLUMN app.agent_step_event.kind_code IS '事件类型。10=工具完成，20=纠错，30=重新规划，40=只读重试，50=参数异常，60=权限拒绝，70=超时，80=待核实，90=服务不可用，100=输出异常，110=重复调用，120=预算耗尽，130=缺少上下文，140=已取消，150=版本失效，160=模型完成。无默认值，不能为空。';
COMMENT ON COLUMN app.agent_step_event.tool_code IS '关联工具。10=列出个人偏好，20=查看偏好详情，30=列出最近图片，40=查看图片状态，50=数值计算，60=数据汇总，70=数据对比，80=查找重复，90=排序筛选，100=读取任务上下文，110=核验结果，120=生成表格。默认 NULL 表示无关联工具。';
COMMENT ON COLUMN app.agent_step_event.elapsed_ms IS '步骤耗时，毫秒，默认 NULL 表示未计时。';
COMMENT ON COLUMN app.agent_step_event.occurred_at IS '事件时间，含时区，默认为数据库当前时间。';
CREATE INDEX idx_agent_step_time ON app.agent_step_event(occurred_at);
COMMENT ON INDEX app.idx_agent_step_time IS '仅扫描最近七个自然日的管理汇总。';
ALTER TABLE app.agent_step_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY agent_step_append ON app.agent_step_event FOR INSERT TO pilot_app WITH CHECK(
    employee_id=app.employee_id() AND EXISTS(SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10));
GRANT INSERT(event_key,step_no,kind_code,tool_code,elapsed_ms) ON app.agent_step_event TO pilot_app;

CREATE FUNCTION app.agent_policy_snapshot() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT jsonb_build_object('configVersion',s.config_version,'recoveryHours',s.recovery_hours,
        'maxSteps',p.max_steps,'budgetMs',p.budget_ms,'requestTimeoutMs',p.request_timeout_ms,'maxTokens',p.max_tokens,
        'maxCorrections',p.max_corrections,'maxReplans',p.max_replans,'readRetries',p.read_retries,
        'memoryEnabled',p.memory_enabled,'disabledTools',p.disabled_tools)
    FROM app.agent_settings s JOIN app.agent_policy p ON p.config_version<=s.config_version
    WHERE s.singleton=1 ORDER BY p.config_version DESC LIMIT 1
$$;
CREATE FUNCTION app.agent_runtime_policy() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT app.agent_policy_snapshot() WHERE EXISTS(
      SELECT 1 FROM app.employee_binding WHERE employee_id=app.employee_id() AND status_code=10)
$$;
CREATE FUNCTION app.agent_policy_save(p_request uuid,p_hours integer,p_version integer,p_steps integer,p_budget integer,
    p_timeout integer,p_tokens integer,p_corrections integer,p_replans integer,p_retries integer,p_memory boolean,p_disabled smallint[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM 1 FROM app.agent_setting_save(p_request,p_hours,p_version);
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_disabled IS DISTINCT FROM ARRAY(SELECT DISTINCT v FROM unnest(p_disabled) v ORDER BY v)
    THEN RAISE EXCEPTION '工具编码必须递增且互异' USING ERRCODE='23514'; END IF;
    INSERT INTO app.agent_policy(config_version,max_steps,budget_ms,request_timeout_ms,max_tokens,
        max_corrections,max_replans,read_retries,memory_enabled,disabled_tools)
    VALUES (p_version+1,p_steps,p_budget,p_timeout,p_tokens,p_corrections,p_replans,p_retries,p_memory,p_disabled);
    RETURN app.agent_policy_snapshot();
END $$;
COMMENT ON FUNCTION app.agent_policy_snapshot IS '管理员仅读取当前策略，不返回员工或历史策略。';
COMMENT ON FUNCTION app.agent_runtime_policy IS '运行角色仅在绑定有效的员工事务中读取当前策略。';
COMMENT ON FUNCTION app.agent_policy_save IS '按预期版本更新管理设置、追加策略和审计。冲突只审计拒绝，异常全部回滚。';

-- 按上海自然日统计。任务按原消息创建日归属，模型按登记日归属，事件按发生日归属。
-- 三类计数分别聚合，避免一步多工具导致任务数和 token 被重复累加。
CREATE FUNCTION app.agent_overview() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
WITH calendar AS (
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - n AS day FROM generate_series(0,6) n
), window_start AS (
    SELECT min(day)::timestamp AT TIME ZONE 'Asia/Shanghai' AS begin_at FROM calendar
), tasks AS (
    SELECT (e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
      count(*) AS total, count(*) FILTER(WHERE stage_code=40) AS delivered,
      count(*) FILTER(WHERE stage_code IN (10,20,30)) AS pending,
      count(*) FILTER(WHERE stage_code=60) AS unconfirmed,
      count(resumed_at) AS resumed, count(resumed_at) FILTER(WHERE stage_code=40) AS recovered,
      round(avg(greatest(0,extract(epoch FROM (r.changed_at-e.created_at))*1000)) FILTER(WHERE stage_code=40)) AS avg_ms
    FROM app.agent_run r JOIN app.memory_event e USING(employee_id,event_key)
    WHERE e.created_at >= (SELECT begin_at FROM window_start) GROUP BY 1
), steps AS (
    SELECT (u.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*) AS total,
      count(*) FILTER(WHERE u.status_code=20) AS completed, count(*) FILTER(WHERE u.status_code=10) AS pending,
      sum(u.input_tokens) AS input_tokens,sum(u.output_tokens) AS output_tokens,
      count(*) FILTER(WHERE u.input_tokens IS NULL OR u.output_tokens IS NULL) AS unknown_tokens
    FROM app.chat_usage u JOIN app.agent_run r USING(employee_id,event_key)
    WHERE u.created_at >= (SELECT begin_at FROM window_start) GROUP BY 1
), events AS (
    SELECT (occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS day,kind_code,tool_code,
      count(*) AS total,round(avg(elapsed_ms)) AS avg_ms
    FROM app.agent_step_event WHERE occurred_at >= (SELECT begin_at FROM window_start) GROUP BY 1,2,3
), daily AS (
    SELECT d.day, jsonb_build_object('day',to_char(d.day,'YYYY-MM-DD'),'tasks',coalesce(t.total,0),
      'delivered',coalesce(t.delivered,0),'pending',coalesce(t.pending,0),'unconfirmed',coalesce(t.unconfirmed,0),
      'resumed',coalesce(t.resumed,0),'recovered',coalesce(t.recovered,0),'avgMs',t.avg_ms,
      'steps',coalesce(s.total,0),'completed',coalesce(s.completed,0),'pendingSteps',coalesce(s.pending,0),
      'inputTokens',s.input_tokens,'outputTokens',s.output_tokens,'unknownTokens',coalesce(s.unknown_tokens,0),
      'events',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',kind_code,'tool',tool_code,'count',total,
        'avgMs',avg_ms) ORDER BY kind_code,tool_code) FROM events e WHERE e.day=d.day),'[]'::jsonb)) AS result
    FROM calendar d LEFT JOIN tasks t USING(day) LEFT JOIN steps s USING(day)
)
SELECT jsonb_agg(result ORDER BY day DESC) FROM daily
$$;
COMMENT ON FUNCTION app.agent_overview IS '管理员只读最近七个上海自然日的任务、模型和事件汇总，无筛选参数、身份及原始数据。';
REVOKE ALL ON FUNCTION app.agent_policy_snapshot(),app.agent_runtime_policy(),
    app.agent_policy_save(uuid,integer,integer,integer,integer,integer,integer,integer,integer,integer,boolean,smallint[]),
    app.agent_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_runtime_policy() TO pilot_app;
GRANT EXECUTE ON FUNCTION app.agent_policy_snapshot(),
    app.agent_policy_save(uuid,integer,integer,integer,integer,integer,integer,integer,integer,integer,boolean,smallint[]),
    app.agent_overview() TO pilot_agent_admin;
INSERT INTO app.schema_migration(version_no) VALUES (15);
