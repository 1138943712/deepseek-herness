-- 单次按网关文本请求体上限 128 KiB、模板开销余量、8192 输出和本地高峰价保守预占 0.35 元。
LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '需排空在途请求'; END IF;
END $$;
CREATE TABLE app.agent_budget (
    config_version integer CONSTRAINT pk_agent_budget PRIMARY KEY,
    task_cny numeric(10,4),
    day_cny numeric(10,4),
    parallel_limit smallint NOT NULL,
    CONSTRAINT ck_agent_budget_version CHECK(config_version>1),
    CONSTRAINT ck_agent_budget_task CHECK(task_cny BETWEEN 0 AND 999999.9999),
    CONSTRAINT ck_agent_budget_day CHECK(day_cny BETWEEN 0 AND 999999.9999),
    CONSTRAINT ck_agent_budget_width CHECK(parallel_limit BETWEEN 1 AND 5)
);
ALTER TABLE app.agent_budget ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE app.agent_budget IS '每行记录一版管理员设定的 Agent 文字请求上限，历史仅追加。首次配置前不设金额上限。';
COMMENT ON COLUMN app.agent_budget.config_version IS '全局配置版本，与管理审计同事务递增。无默认值，不可为空。';
COMMENT ON COLUMN app.agent_budget.task_cny IS '单条消息的累计人民币元上限。默认 NULL 不限，零表示不允许外发。';
COMMENT ON COLUMN app.agent_budget.day_cny IS '每位员工在上海自然日的人民币元上限。默认 NULL 不限，零表示不允许外发。';
COMMENT ON COLUMN app.agent_budget.parallel_limit IS '同批文字分支最大并发数，1 至 5，无默认值，不可为空，仍受任务类型上限约束。';
CREATE FUNCTION app.agent_budget_snapshot() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT jsonb_build_object('configVersion',s.config_version,'taskCny',p.task_cny::text,
        'dayCny',p.day_cny::text,'parallelLimit',coalesce(p.parallel_limit,5))
    FROM app.agent_settings s LEFT JOIN app.agent_budget p ON p.config_version<=s.config_version
    WHERE s.singleton=1 ORDER BY p.config_version DESC LIMIT 1
$$;
CREATE FUNCTION app.agent_budget_save(p_id uuid,p_version integer,p_task numeric,p_day numeric,p_width integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE hours integer;
BEGIN
    IF scale(p_task)>4 OR scale(p_day)>4 THEN RAISE EXCEPTION '金额最多四位小数'; END IF;
    SELECT recovery_hours INTO STRICT hours FROM app.agent_settings WHERE singleton=1 FOR UPDATE;
    PERFORM 1 FROM app.agent_setting_save(p_id,hours,p_version);
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO app.agent_budget(config_version,task_cny,day_cny,parallel_limit)
      VALUES(p_version+1,p_task,p_day,p_width);
    RETURN app.agent_budget_snapshot();
END $$;
CREATE FUNCTION app.agent_parallel_limit() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT (app.agent_budget_snapshot()->>'parallelLimit')::integer WHERE EXISTS(
      SELECT FROM app.employee_binding WHERE employee_id=app.employee_id() AND status_code=10)
$$;
CREATE FUNCTION app.guard_agent_budget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    policy app.agent_budget%ROWTYPE;
    used_task numeric;
    used_day numeric;
    current_version integer;
    day_start timestamptz;
    reserve constant numeric:=0.3500;
BEGIN
    -- 只管已登记的文字 Agent。生图、识图和整理有各自的额度，不借此入口改变权限。
    IF NOT EXISTS(SELECT FROM app.agent_run r WHERE r.employee_id=NEW.employee_id AND r.event_key=NEW.event_key)
       THEN RETURN NEW; END IF;
    SELECT config_version INTO STRICT current_version FROM app.agent_settings WHERE singleton=1 FOR SHARE;
    SELECT * INTO policy FROM app.agent_budget WHERE config_version<=current_version ORDER BY config_version DESC LIMIT 1;
    IF policy.task_cny IS NULL AND policy.day_cny IS NULL THEN RETURN NEW; END IF;
    IF NEW.employee_id IS DISTINCT FROM app.employee_id() THEN RAISE EXCEPTION '授权不匹配'; END IF;
    -- 并发请求同一员工同一把锁。锁释放后下一条查询使用已提交的新快照，预占随登记原子提交。
    PERFORM pg_advisory_xact_lock(hashtextextended('pilot-agent-budget/'||NEW.employee_id::text,0));
    NEW.created_at:=clock_timestamp();
    day_start:=date_trunc('day',NEW.created_at,'Asia/Shanghai');
    WITH charges AS (
       SELECT u.event_key,u.created_at,
         coalesce(u.cost,CASE WHEN u.status_code=20 AND u.price_version IN (10,20)
           AND u.input_tokens IS NOT NULL AND u.output_tokens IS NOT NULL
           THEN (2*u.input_tokens::numeric+8*u.output_tokens::numeric)/1000000 ELSE reserve END) AS amount
       FROM app.chat_usage u JOIN app.agent_run r USING(employee_id,event_key)
       WHERE u.employee_id=NEW.employee_id AND (u.event_key=NEW.event_key OR u.created_at>=day_start)
    )
    SELECT coalesce(sum(amount) FILTER(WHERE event_key=NEW.event_key),0),
           coalesce(sum(amount) FILTER(WHERE created_at>=day_start AND created_at<day_start+interval '24 hours'),0)
      INTO used_task,used_day FROM charges;
    IF used_task+reserve>policy.task_cny OR used_day+reserve>policy.day_cny THEN
        RAISE EXCEPTION '本次文字协作超出金额上限' USING ERRCODE='P7B01';
    END IF;
    RETURN NEW;
END $$;
COMMENT ON FUNCTION app.agent_budget_snapshot IS '管理员读取当前金额与并发设置，不返回员工数据。';
COMMENT ON FUNCTION app.agent_budget_save IS '按预期版本保存全局文字额度，审计失败则回滚。';
COMMENT ON FUNCTION app.agent_parallel_limit IS '生效的员工绑定只读取分支并发上限。';
COMMENT ON FUNCTION app.guard_agent_budget IS 'Agent 请求发送前，按员工、原事件和上海自然日核对预占。未知或失败且无账单的请求保留预占。';
REVOKE ALL ON FUNCTION app.agent_budget_snapshot(),app.agent_budget_save(uuid,integer,numeric,numeric,integer),
    app.agent_parallel_limit(),app.guard_agent_budget() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_budget_snapshot(),app.agent_budget_save(uuid,integer,numeric,numeric,integer) TO pilot_agent_admin;
GRANT EXECUTE ON FUNCTION app.agent_parallel_limit() TO pilot_app;
CREATE TRIGGER agent_budget_guard BEFORE INSERT ON app.chat_usage FOR EACH ROW
    WHEN (NEW.status_code=10) EXECUTE FUNCTION app.guard_agent_budget();
INSERT INTO app.schema_migration(version_no) VALUES(26);
