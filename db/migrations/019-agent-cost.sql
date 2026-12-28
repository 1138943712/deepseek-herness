-- v19 增量计量。已有账本不回填，外发请求仍按员工、消息和步骤登记一次。
LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
    IF NOT EXISTS(SELECT FROM app.schema_migration WHERE version_no=18)
       OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.chat_usage'::regclass
           AND attname='cost' AND format_type(atttypid,atttypmod)='numeric(20,10)' AND NOT atthasdef AND NOT attnotnull)
    THEN RAISE EXCEPTION '旧账本版本或实付字段不匹配'; END IF;
END $$;

ALTER TABLE app.chat_usage
    ADD COLUMN cache_hit_tokens integer,
    ADD COLUMN cache_miss_tokens integer,
    ADD COLUMN price_version smallint,
    ADD COLUMN estimated_cost numeric(20,10),
    ADD COLUMN provider_request_id varchar(128),
    ADD COLUMN billing_request_id uuid,
    ADD CONSTRAINT ck_chat_usage_cache CHECK ((
        (cache_hit_tokens IS NULL AND cache_miss_tokens IS NULL)
        OR (status_code IN (20,30) AND cache_hit_tokens>=0 AND cache_miss_tokens>=0
            AND cache_hit_tokens::bigint+cache_miss_tokens=input_tokens)
    ) IS TRUE),
    ADD CONSTRAINT ck_chat_usage_price_version CHECK (price_version IN (10,20)),
    ADD CONSTRAINT ck_chat_usage_estimate CHECK ((
        (estimated_cost IS NULL AND price_version IS NULL)
        OR (price_version IS NOT NULL AND model_id='deepseek-flash'
            AND estimated_cost=(cache_hit_tokens*0.00000002 + cache_miss_tokens*0.000001 + output_tokens*0.000004)
                * CASE price_version WHEN 10 THEN 1 WHEN 20 THEN 2 END)
    ) IS TRUE),
    ADD CONSTRAINT ck_chat_usage_provider CHECK (provider_request_id IS NULL OR
        (status_code IN (20,30) AND provider_request_id COLLATE "C" ~ '^[a-zA-Z0-9_-]{1,128}$'
            AND provider_request_id COLLATE "C" !~* '^sk[-_]')),
    ADD CONSTRAINT ck_chat_usage_billing CHECK (
        (provider_request_id IS NULL AND billing_request_id IS NULL)
        OR (provider_request_id IS NOT NULL AND (billing_request_id IS NULL)=(cost IS NULL)));
COMMENT ON COLUMN app.chat_usage.cache_hit_tokens IS '本次输入中命中缓存的 token 数，服务商回执。默认 NULL 表示未提供或无法核实。';
COMMENT ON COLUMN app.chat_usage.cache_miss_tokens IS '本次输入中未命中缓存的 token 数，服务商回执。默认 NULL 表示未提供或无法核实。';
COMMENT ON COLUMN app.chat_usage.price_version IS 'DeepSeek Flash 人民币公开价版本。10=2026-12-29 空闲，20=2026-12-29 高峰。默认 NULL 表示没有可用估价。';
COMMENT ON COLUMN app.chat_usage.estimated_cost IS '按该次计价版本和实际 token 数估算的人民币元，含失败回执。默认 NULL 表示无法估算，不能作为实扣。';
COMMENT ON COLUMN app.chat_usage.provider_request_id IS 'DeepSeek 返回的补全编号，按原文保存，受控账单匹配使用。默认 NULL 表示缺失或无法核实。';
COMMENT ON COLUMN app.chat_usage.billing_request_id IS '成功核对实付时生成的运维审计请求号，关联本人结算审计。默认 NULL 表示尚未登记对账事件。';
COMMENT ON CONSTRAINT ck_chat_usage_cache ON app.chat_usage IS '缓存命中与未命中必须成对出现、非负且合计等于输入，只能在终态写入。';
COMMENT ON CONSTRAINT ck_chat_usage_estimate ON app.chat_usage IS '冻结 2026-12-29 人民币元单价。每百万 token 命中、未命中、输出分别为空闲 0.02、1、4 和高峰 0.04、2、8。';
COMMENT ON CONSTRAINT ck_chat_usage_billing ON app.chat_usage IS '新回执的实际费用必须与对账审计号同时写入，未提供服务商编号的历史行不回填。';
CREATE INDEX idx_chat_usage_provider ON app.chat_usage(provider_request_id) WHERE provider_request_id IS NOT NULL;
COMMENT ON INDEX app.idx_chat_usage_provider IS '受控账单按补全编号查找。重复编号保留原始用量，对账时拒绝歧义匹配。';
CREATE INDEX idx_chat_usage_created ON app.chat_usage(created_at);
COMMENT ON INDEX app.idx_chat_usage_created IS '管理端按登记时间读取近 24 小时的全局计费聚合。';

-- 保留原 RLS 登记和结算策略。员工应用可在 10 转 20/30 时写入补全编号，不能回读或代填实付。
REVOKE SELECT ON app.chat_usage FROM pilot_app;
GRANT SELECT (employee_id,event_key,model_id,template_version,status_code,input_tokens,output_tokens,cost,
    created_at,step_no,cache_hit_tokens,cache_miss_tokens,price_version,estimated_cost) ON app.chat_usage TO pilot_app;
GRANT UPDATE (cache_hit_tokens,cache_miss_tokens,price_version,estimated_cost,provider_request_id)
    ON app.chat_usage TO pilot_app;

CREATE FUNCTION app.agent_cost_summary() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
WITH totals AS (
    SELECT model_id,template_version,price_version,
        jsonb_build_object('modelId',model_id,'templateVersion',template_version,'priceVersion',price_version,
            'calls',count(*),'completed',count(*) FILTER (WHERE status_code=20),
            'failed',count(*) FILTER (WHERE status_code=30),'pending',count(*) FILTER (WHERE status_code=10),
            'inputTokens',sum(input_tokens),'outputTokens',sum(output_tokens),
            'cacheHitTokens',sum(cache_hit_tokens),'cacheMissTokens',sum(cache_miss_tokens),
            'usageCount',count(*) FILTER (WHERE input_tokens IS NOT NULL AND output_tokens IS NOT NULL),
            'cacheCount',count(cache_hit_tokens),'estimateCount',count(estimated_cost),
            'estimatedCost',sum(estimated_cost)::text,'billedCount',count(cost),'cost',sum(cost)::text,
            'failedEstimateCount',count(estimated_cost) FILTER (WHERE status_code=30),
            'failedEstimatedCost',(sum(estimated_cost) FILTER (WHERE status_code=30))::text) AS result
    FROM app.chat_usage
    WHERE created_at>=statement_timestamp()-interval '24 hours' AND created_at<statement_timestamp()
    GROUP BY model_id,template_version,price_version
)
SELECT coalesce(jsonb_agg(result ORDER BY model_id,template_version,price_version),'[]'::jsonb) FROM totals
$$;
COMMENT ON FUNCTION app.agent_cost_summary IS '仅供管理端读取近 24 小时对话登记的匿名合计。用量和金额只累加已知值，金额以人民币元十进制字符串返回。';
REVOKE ALL ON FUNCTION app.agent_cost_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_cost_summary() TO pilot_agent_admin;

-- 仅在可信账单已离线校验后由运维短事务调用。按编号唯一定位，再核对用量，不能用相同用量消除重号歧义。
CREATE FUNCTION app.reconcile_chat_cost(p_id text,p_input integer,p_output integer,p_cost numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    item record;
    audit_id uuid:=gen_random_uuid();
BEGIN
    IF (p_id COLLATE "C" ~ '^[a-zA-Z0-9_-]{1,128}$' AND p_id COLLATE "C" !~* '^sk[-_]'
        AND p_input>=0 AND p_output>=0
        AND p_cost>=0 AND p_cost<10000000000 AND p_cost=trunc(p_cost,10)) IS NOT TRUE
    THEN RAISE EXCEPTION '账单编号、用量或金额不合法' USING ERRCODE='22023'; END IF;
    IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted')
    THEN RAISE EXCEPTION '对账需要 READ COMMITTED 事务' USING ERRCODE='25000'; END IF;
    -- 排除并行登记相同编号或并行对账，取得锁后再按最新已提交数据核对。
    LOCK TABLE app.chat_usage IN SHARE ROW EXCLUSIVE MODE;
    BEGIN
        SELECT employee_id,event_key,step_no,model_id,status_code,input_tokens,output_tokens,cost
            INTO STRICT item FROM app.chat_usage WHERE provider_request_id=p_id;
    EXCEPTION WHEN no_data_found OR too_many_rows THEN
        RAISE EXCEPTION '账单没有唯一匹配的请求' USING ERRCODE='22023';
    END;
    IF item.model_id<>'deepseek-flash' OR item.status_code NOT IN (20,30)
       OR item.input_tokens IS DISTINCT FROM p_input OR item.output_tokens IS DISTINCT FROM p_output
       OR (item.cost IS NOT NULL AND item.cost<>p_cost)
    THEN RAISE EXCEPTION '账单状态、用量或金额与原记录不匹配' USING ERRCODE='22023'; END IF;
    IF item.cost IS NOT NULL THEN RETURN false; END IF;
    UPDATE app.chat_usage SET cost=p_cost,billing_request_id=audit_id
    WHERE employee_id=item.employee_id AND event_key=item.event_key AND step_no=item.step_no AND cost IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION '原请求已变化，请重新核对'; END IF;
    INSERT INTO app.audit_event(request_id,employee_id,executor,audit_action_code,audit_outcome_code,object_id,auth_version)
        SELECT audit_id,employee_id,current_user,80,10,audit_id::text,auth_version
        FROM app.employee_binding WHERE employee_id=item.employee_id;
    IF NOT FOUND THEN RAISE EXCEPTION '对账审计未登记'; END IF;
    RETURN true;
END $$;
COMMENT ON FUNCTION app.reconcile_chat_cost IS '仅由可信运维核对服务商编号、输入和输出 token、人民币实付，首次登记返回真，相同请求幂等返回假。拒绝重号、用量或金额冲突。';
REVOKE ALL ON FUNCTION app.reconcile_chat_cost(text,integer,integer,numeric) FROM PUBLIC;

INSERT INTO app.schema_migration(version_no) VALUES (19);
