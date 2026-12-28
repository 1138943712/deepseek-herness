-- 与 v19 共用受控维护窗口。旧事件不回填，也不从对话正文推断原因。
LOCK TABLE app.agent_run,app.chat_usage,app.agent_step_event IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
END $$;

ALTER TABLE app.agent_step_event
    ADD COLUMN delivery_reason_code smallint,
    ADD CONSTRAINT ck_agent_delivery_reason CHECK (delivery_reason_code IN (10,20,30,40,50,60,70)),
    ADD CONSTRAINT ck_agent_delivery_kind CHECK (delivery_reason_code IS NULL OR kind_code=290);
COMMENT ON COLUMN app.agent_step_event.delivery_reason_code IS
    '未交付原因。10=模型请求澄清，20=预算不符，30=排班不符，40=篇幅不符，50=名称不符，60=格式或其他约束，70=结构化结果不完整。默认 NULL 表示非澄清事件或旧版未细分。';
COMMENT ON CONSTRAINT ck_agent_delivery_reason ON app.agent_step_event IS '只记录固定数字原因，不存用户原话或模型输出。';
COMMENT ON CONSTRAINT ck_agent_delivery_kind ON app.agent_step_event IS '仅 290 答案需要澄清事件可补充原因。';
CREATE INDEX idx_agent_step_turn ON app.agent_step_event(employee_id,event_key);
COMMENT ON INDEX app.idx_agent_step_turn IS '在本轮员工范围内合并多步诊断，避免跨员工关联。';
GRANT INSERT(delivery_reason_code) ON app.agent_step_event TO pilot_app;

CREATE FUNCTION app.agent_delivery_summary() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
-- 先用时间索引找候选，再按整轮最早登记划窗。跨窗的后续调用不能单独成为一轮。
WITH window_bounds AS (
    SELECT statement_timestamp()-interval '24 hours' AS begin_at,statement_timestamp() AS end_at
), candidates AS (
    SELECT employee_id,event_key FROM app.chat_usage,window_bounds
    WHERE template_version BETWEEN 26 AND 30 AND created_at>=begin_at AND created_at<end_at
    UNION
    SELECT employee_id,event_key FROM app.agent_step_event,window_bounds
    WHERE kind_code=260 AND occurred_at>=begin_at AND occurred_at<end_at
), turns AS (
    SELECT r.stage_code,e.*,u.*
    FROM candidates c CROSS JOIN window_bounds w
    LEFT JOIN app.agent_run r USING(employee_id,event_key)
    -- 步骤与调用各自汇总为一行，避免一次调用的多个事件放大金额。
    CROSS JOIN LATERAL (
        SELECT min(occurred_at) FILTER (WHERE kind_code=260) AS saved_at,
            count(DISTINCT kind_code) FILTER (WHERE kind_code IN (270,280,290)) AS verdicts,
            bool_or(kind_code IN (270,280)) AS accepted,
            count(DISTINCT coalesce(delivery_reason_code,160)) FILTER (WHERE kind_code=290) AS reasons,
            max(coalesce(delivery_reason_code,160)) FILTER (WHERE kind_code=290) AS rejection,
            -- 并行异常只归入一个组，优先采用步号最小的失败。诊断明细与同一步输出异常同类。
            (array_agg(CASE WHEN kind_code=70 THEN 120 WHEN kind_code=90 THEN 130
                        WHEN kind_code=120 THEN 140 WHEN kind_code=80 THEN 150 ELSE 110 END
                        ORDER BY step_no,(kind_code=80),kind_code)
                FILTER (WHERE kind_code IN (50,60,70,80,90,100,120,170,180,190,200,210,220,230)))[1] AS failure
        FROM app.agent_step_event
        WHERE employee_id=c.employee_id AND event_key=c.event_key AND occurred_at<w.end_at
    ) e
    CROSS JOIN LATERAL (
        SELECT min(created_at) FILTER (WHERE template_version BETWEEN 26 AND 30) AS registered_at,
            count(*) AS calls,count(*) FILTER (WHERE status_code=30) AS failed,
            count(estimated_cost) AS estimates,sum(estimated_cost) AS estimated,
            count(cost) AS billed,sum(cost) AS paid
        FROM app.chat_usage
        WHERE employee_id=c.employee_id AND event_key=c.event_key AND created_at<w.end_at
    ) u
    WHERE least(e.saved_at,u.registered_at)>=w.begin_at
), outcomes AS (
    SELECT *,
        CASE WHEN stage_code IN (10,20,30) THEN 30
             WHEN stage_code IN (50,60,70,80) THEN 20
             WHEN stage_code=40 AND verdicts=1 AND accepted THEN 10
             WHEN stage_code=40 AND verdicts=1 AND reasons=1 THEN 20
             ELSE 40 END AS outcome
    FROM turns
), classified AS (
    SELECT *, CASE WHEN outcome=20 THEN
        CASE stage_code WHEN 40 THEN rejection WHEN 50 THEN 80 WHEN 60 THEN coalesce(failure,150)
            WHEN 70 THEN 90 WHEN 80 THEN 100 END END AS reason
    FROM outcomes
), totals AS (
    SELECT outcome,reason,jsonb_build_object('outcomeCode',outcome,'reasonCode',reason,
        'runs',count(*),'calls',sum(calls),'failedCalls',sum(failed),
        'estimateCount',sum(estimates),'estimatedCost',sum(estimated)::text,
        'billedCount',sum(billed),'cost',sum(paid)::text,
        'unestimatedRuns',count(*) FILTER (WHERE estimates<calls),
        'unbilledRuns',count(*) FILTER (WHERE billed<calls)) AS result
    FROM classified GROUP BY outcome,reason
)
SELECT coalesce(jsonb_agg(result ORDER BY outcome,reason),'[]'::jsonb) FROM totals
$$;
COMMENT ON FUNCTION app.agent_delivery_summary IS
    '管理端近 24 小时启动的文字协作整轮匿名汇总，费用为已知人民币元十进制字符串。结果 10=成稿交付，20=未交付，30=处理中或待交付，40=结果未知。仅未交付有原因，10 至 70 同步骤原因，80=取消，90=过期，100=版本失效，110=模型输出异常，120=超时，130=服务不可用，140=预算耗尽，150=其他失败或待核实，160=旧版澄清或拦截。';
REVOKE ALL ON FUNCTION app.agent_delivery_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_delivery_summary() TO pilot_agent_admin;
INSERT INTO app.schema_migration(version_no) VALUES (20);
