-- 由 migrate.sql 在 pilot_owner 下执行。已有素材只读，无回填。
CREATE TABLE app.image_task (
    employee_id bigint NOT NULL,
    task_id uuid NOT NULL,
    auth_version integer NOT NULL,
    session_key text NOT NULL,
    event_key text NOT NULL,
    output_no integer NOT NULL DEFAULT 1,
    fingerprint text NOT NULL,
    model_id text NOT NULL,
    execution_mode_code smallint NOT NULL,
    input_type_code smallint NOT NULL,
    request_text text,
    reference_asset_id bigint,
    reference_sha256 text,
    stage_code smallint NOT NULL,
    result_code smallint,
    failure_code integer,
    output_asset_id bigint,
    frozen_at timestamptz,
    version_no integer NOT NULL DEFAULT 1,
    execution_id uuid,
    lease_until timestamptz,
    next_at timestamptz DEFAULT clock_timestamp(),
    poll_count integer NOT NULL DEFAULT 0,
    archive_count integer NOT NULL DEFAULT 0,
    progress integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_image_task PRIMARY KEY (employee_id, task_id),
    CONSTRAINT uq_image_task_key UNIQUE (employee_id, session_key, event_key, output_no),
    CONSTRAINT uq_image_task_output UNIQUE (employee_id, output_asset_id),
    CONSTRAINT fk_image_task_binding FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT fk_image_task_reference FOREIGN KEY (employee_id, reference_asset_id) REFERENCES app.asset(employee_id,asset_id),
    CONSTRAINT fk_image_task_output FOREIGN KEY (employee_id, output_asset_id) REFERENCES app.asset(employee_id,asset_id),
    CONSTRAINT ck_image_task_versions CHECK (auth_version > 0 AND version_no > 0 AND output_no = 1),
    CONSTRAINT ck_image_task_keys CHECK (session_key ~ '^[0-9a-f]{64}$' AND event_key ~ '^[0-9a-f]{64}$'
        AND fingerprint ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_image_task_model CHECK (model_id='gpt-image-2.6'),
    CONSTRAINT ck_image_task_execution_mode_code CHECK (execution_mode_code IN (10, 20)),
    CONSTRAINT ck_image_task_input_type_code CHECK (input_type_code IN (10, 20)),
    CONSTRAINT ck_image_task_stage_code CHECK (stage_code IN (10, 20, 30, 40, 50)),
    CONSTRAINT ck_image_task_result_code CHECK (result_code IN (10, 20, 30)),
    CONSTRAINT ck_image_task_failure_code CHECK (failure_code IN (40001,40020,40030,40101,40301,40401,40901,40902,40910,42901,42940,50001,50301,50340)),
    CONSTRAINT ck_image_task_reference CHECK ((input_type_code=20)=(reference_asset_id IS NOT NULL)
        AND (input_type_code=20)=(reference_sha256 IS NOT NULL) AND reference_sha256 ~ '^[0-9a-f]{64}$'
        AND reference_asset_id <> output_asset_id),
    CONSTRAINT ck_image_task_pair CHECK ((
        (stage_code IN (10,20,30,40) AND result_code IS NULL)
        OR (stage_code=30 AND result_code=30)
        OR (stage_code=50 AND result_code IN (10,20))
    ) IS TRUE),
    CONSTRAINT ck_image_task_final CHECK (
        (result_code IS NOT DISTINCT FROM 10)=(output_asset_id IS NOT NULL)
        AND (result_code IS NOT DISTINCT FROM 20)=(failure_code IS NOT NULL)),
    CONSTRAINT ck_image_task_lease CHECK ((execution_id IS NULL)=(lease_until IS NULL)),
    CONSTRAINT ck_image_task_frozen CHECK (frozen_at IS NULL OR stage_code=10),
    CONSTRAINT ck_image_task_payload CHECK ((stage_code=10 AND frozen_at IS NULL)=(request_text IS NOT NULL)
        AND length(btrim(request_text)) BETWEEN 1 AND 2000),
    CONSTRAINT ck_image_task_progress CHECK (progress BETWEEN 0 AND 100 AND poll_count>=0 AND archive_count>=0)
);
COMMENT ON TABLE app.image_task IS '每行对应员工在一条原消息里指定的一张图片，冻结与结果分离，终态不可重开。';
COMMENT ON COLUMN app.image_task.employee_id IS '原始请求所属员工，来自授权事务。';
COMMENT ON COLUMN app.image_task.task_id IS '本地任务 UUID，查询时必须同时限定员工。';
COMMENT ON COLUMN app.image_task.auth_version IS '受理时绑定版本，旧授权无法取得提交权。';
COMMENT ON COLUMN app.image_task.session_key IS '本人会话的 SHA-256 摘要。';
COMMENT ON COLUMN app.image_task.event_key IS '原消息的 SHA-256 摘要，重放不改变。';
COMMENT ON COLUMN app.image_task.output_no IS '本次出图序号，试点默认且仅允许第 1 张。';
COMMENT ON COLUMN app.image_task.fingerprint IS '参数指纹，版本 1，SHA-256 摘要，含输入方式和素材版本。';
COMMENT ON COLUMN app.image_task.model_id IS '登记时确定的外部模型标识。';
COMMENT ON COLUMN app.image_task.execution_mode_code IS '执行模式。10=模拟，20=真实。无默认值，不能为空。';
COMMENT ON COLUMN app.image_task.input_type_code IS '生图输入方式。10=文生图，20=参考图生图。无默认值，不能为空。';
COMMENT ON COLUMN app.image_task.request_text IS '本轮合格的生图指令，冻结、结束或登记提交尝试即清空。默认 NULL 表示已清空。';
COMMENT ON COLUMN app.image_task.reference_asset_id IS '本人所选参考素材编号，默认 NULL 表示文生图。';
COMMENT ON COLUMN app.image_task.reference_sha256 IS '本人参考素材的 SHA-256 摘要，默认 NULL 表示文生图。';
COMMENT ON COLUMN app.image_task.stage_code IS '执行阶段。10=已登记，20=提交中，30=核对中，40=归档中，50=已结束。无默认值，不能为空。';
COMMENT ON COLUMN app.image_task.result_code IS '执行结果。10=成功，20=明确失败，30=结果未知。默认 NULL 表示尚无结果。';
COMMENT ON COLUMN app.image_task.failure_code IS '明确失败原因。40001=字段错误或缺失，40020=素材格式或尺寸不符合要求，40030=模型不支持当前参数组合，40101=未登录或登录过期，40301=当前账号无此功能权限，40401=对象不存在或不属于本人，40901=重复键参数冲突，40902=编辑版本过期，40910=本人记忆已停用，42901=操作过频，42940=员工日月上限或验收名额不足，50001=服务内部异常，50301=服务暂不可用，50340=无法核算额度。默认 NULL 表示无错误。';
COMMENT ON COLUMN app.image_task.output_asset_id IS '本人成品素材编号，默认 NULL 表示还没有归档成功。';
COMMENT ON COLUMN app.image_task.frozen_at IS '因账号停用而冻结的时间，默认 NULL 表示未标记冻结。含时区。';
COMMENT ON COLUMN app.image_task.version_no IS '状态版本，默认 1，修改时自动递增。';
COMMENT ON COLUMN app.image_task.execution_id IS '当前执行者的随机领取标识，默认 NULL 表示未领取。';
COMMENT ON COLUMN app.image_task.lease_until IS '本次领取截止时间，含时区。默认 NULL 表示未领取。';
COMMENT ON COLUMN app.image_task.next_at IS '下一次调度时间，含时区，默认立即处理。NULL 表示不再自动领取。';
COMMENT ON COLUMN app.image_task.poll_count IS '已登记的查单次数，默认 0，重启保留。';
COMMENT ON COLUMN app.image_task.archive_count IS '已登记的归档尝试次数，默认 0，重启保留。';
COMMENT ON COLUMN app.image_task.progress IS '进度百分比整数，默认 0，不能单独作为成功证据。';
COMMENT ON COLUMN app.image_task.created_at IS '登记时间，含时区，默认数据库当前时间。';
COMMENT ON COLUMN app.image_task.updated_at IS '最近状态变动时间，含时区，默认数据库当前时间。';
COMMENT ON CONSTRAINT ck_image_task_pair ON app.image_task IS '仅允许七种阶段结果组合，核对中可为未知，已结束须有明确结果。';
COMMENT ON CONSTRAINT uq_image_task_key ON app.image_task IS '按本人、会话、原消息和序号防重，不因切换执行模式或版本而重复登记。';
CREATE INDEX idx_image_task_pending ON app.image_task(employee_id,next_at,task_id)
    WHERE stage_code<>50 AND frozen_at IS NULL AND next_at IS NOT NULL;
CREATE INDEX idx_image_task_history ON app.image_task(employee_id,created_at DESC,task_id DESC);

-- 以员工为粒度锁定同一行，日、月计数及金额均取自原提交明细，不另行重置累计值。
CREATE TABLE app.image_quota (
    employee_id bigint CONSTRAINT pk_image_quota PRIMARY KEY,
    version_no integer NOT NULL,
    effective_at timestamptz NOT NULL,
    business_zone text NOT NULL,
    currency text NOT NULL,
    day_count integer,
    month_count integer,
    day_amount numeric(20,8),
    month_amount numeric(20,8),
    upper_cost numeric(20,8),
    paused_at timestamptz,
    CONSTRAINT fk_image_quota_employee FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT ck_image_quota_config CHECK (version_no>0 AND business_zone='Asia/Shanghai' AND currency='CNY'),
    CONSTRAINT ck_image_quota_count CHECK (day_count>=0 AND month_count>=0),
    CONSTRAINT ck_image_quota_amount CHECK (day_amount>=0 AND day_amount<'Infinity' AND month_amount>=0
        AND month_amount<'Infinity' AND upper_cost>=0 AND upper_cost<'Infinity')
);
COMMENT ON TABLE app.image_quota IS '员工的真实生图额度版本，运维显式配置四项限制，0 禁用该项消费，缺行停发。';
COMMENT ON COLUMN app.image_quota.employee_id IS '生图额度所属员工编号。';
COMMENT ON COLUMN app.image_quota.version_no IS '运维配置版本，调整必须递增。';
COMMENT ON COLUMN app.image_quota.effective_at IS '本版本生效时间，含时区。';
COMMENT ON COLUMN app.image_quota.business_zone IS '业务日和自然月统一按上海时区计算。';
COMMENT ON COLUMN app.image_quota.currency IS '额度和归属账单的 ISO 货币标识，试点人民币元。';
COMMENT ON COLUMN app.image_quota.day_count IS '每日最大发单次数，NULL 表示明确关闭次数限制。';
COMMENT ON COLUMN app.image_quota.month_count IS '每月最大发单次数，NULL 表示明确关闭次数限制。';
COMMENT ON COLUMN app.image_quota.day_amount IS '每日最高金额，单位元。NULL 表示明确关闭金额限制。';
COMMENT ON COLUMN app.image_quota.month_amount IS '每月最高金额，单位元。NULL 表示明确关闭金额限制。';
COMMENT ON COLUMN app.image_quota.upper_cost IS '每次可靠的费用上界，单位元。NULL 表示未知，启用金额限制时停发。';
COMMENT ON COLUMN app.image_quota.paused_at IS '超额告警时间，含时区。默认 NULL 表示未暂停。';
INSERT INTO app.image_quota(employee_id,version_no,effective_at,business_zone,currency,day_count,month_count,
                            day_amount,month_amount,upper_cost)
    VALUES (101,1,clock_timestamp(),'Asia/Shanghai','CNY',1,1,NULL,NULL,NULL),
           (102,1,clock_timestamp(),'Asia/Shanghai','CNY',1,1,NULL,NULL,NULL);

CREATE TABLE app.image_attempt (
    employee_id bigint NOT NULL,
    task_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    account_ref text NOT NULL,
    node_ref text NOT NULL,
    request_digest text NOT NULL,
    memory_refs jsonb NOT NULL,
    template_version integer NOT NULL DEFAULT 1,
    provider_task_id text,
    usage_data jsonb,
    batch_id uuid,
    business_date date NOT NULL,
    currency text NOT NULL,
    quota_version integer,
    reserved_cost numeric(20,8),
    cost numeric(20,8),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_image_attempt PRIMARY KEY (employee_id,attempt_id),
    CONSTRAINT uq_image_attempt_task UNIQUE (employee_id,task_id),
    CONSTRAINT uq_image_attempt_provider UNIQUE (account_ref,provider_task_id),
    CONSTRAINT fk_image_attempt_task FOREIGN KEY (employee_id,task_id) REFERENCES app.image_task(employee_id,task_id),
    CONSTRAINT ck_image_attempt_keys CHECK (request_digest ~ '^[0-9a-f]{64}$' AND template_version>0
        AND length(account_ref) BETWEEN 1 AND 200 AND length(node_ref) BETWEEN 1 AND 200
        AND length(provider_task_id) BETWEEN 1 AND 200),
    CONSTRAINT ck_image_attempt_memory CHECK (jsonb_typeof(memory_refs)='array' AND jsonb_array_length(memory_refs)<=9),
    CONSTRAINT ck_image_attempt_usage CHECK (jsonb_typeof(usage_data)='object' AND pg_column_size(usage_data)<=2048),
    CONSTRAINT ck_image_attempt_quota CHECK ((batch_id IS NULL)=(quota_version IS NULL) AND quota_version>0
        AND currency='CNY' AND reserved_cost>=0 AND reserved_cost<'Infinity' AND cost>=0 AND cost<'Infinity')
);
COMMENT ON TABLE app.image_attempt IS '一次生图提交的唯一尝试兼单项费用台账。未知回执也保留，禁止自动补单。';
COMMENT ON COLUMN app.image_attempt.employee_id IS '提交员工，和原始任务联合关联。';
COMMENT ON COLUMN app.image_attempt.task_id IS '该员工待提交的任务标识。';
COMMENT ON COLUMN app.image_attempt.attempt_id IS '原始尝试 UUID，不因查单或接管而改变。';
COMMENT ON COLUMN app.image_attempt.account_ref IS '原服务商账号与配置版本的非敏感引用，不存密钥。';
COMMENT ON COLUMN app.image_attempt.node_ref IS '原服务节点的非敏感引用，禁止切换节点查单。';
COMMENT ON COLUMN app.image_attempt.request_digest IS '提交前最终请求 SHA-256 摘要，不含提示词原文。';
COMMENT ON COLUMN app.image_attempt.memory_refs IS '本次有效的记忆编号和版本号数组，按本人校验，删除后仅保留无正文证据。';
COMMENT ON COLUMN app.image_attempt.template_version IS '原始构造模板版本，默认 1。';
COMMENT ON COLUMN app.image_attempt.provider_task_id IS '原账号下唯一的外部回执号，保留前导零。默认 NULL 表示尚未核验。';
COMMENT ON COLUMN app.image_attempt.usage_data IS '经适配器筛选的用量对象，默认 NULL 表示未知。';
COMMENT ON COLUMN app.image_attempt.batch_id IS '本次真实验收批次 UUID，NULL 表示模拟。员工名额不随批次变化重置。';
COMMENT ON COLUMN app.image_attempt.business_date IS '提交时在额度时区的业务日期，后续结算仍归该日。';
COMMENT ON COLUMN app.image_attempt.currency IS '单笔计费币种，试点人民币元。';
COMMENT ON COLUMN app.image_attempt.quota_version IS '提交时的有效额度版本，NULL 表示模拟。';
COMMENT ON COLUMN app.image_attempt.reserved_cost IS '原始费用预占，单位元，NULL 表示没有可靠上界。结算后以实付替代。';
COMMENT ON COLUMN app.image_attempt.cost IS '单项账单实付，单位元，默认 NULL 表示未知，明确免费才写 0。';
COMMENT ON COLUMN app.image_attempt.created_at IS '登记尝试时间，含时区，默认数据库当前时间。';
CREATE UNIQUE INDEX ux_image_attempt_slot ON app.image_attempt(employee_id) WHERE batch_id IS NOT NULL;
COMMENT ON INDEX app.ux_image_attempt_slot IS '仅试点使用，按员工全期一个名额，失败超时也不释放。';

CREATE TABLE app.image_evidence (
    employee_id bigint NOT NULL,
    attempt_id uuid NOT NULL,
    provider_task_id text NOT NULL,
    receipt_digest text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_image_evidence PRIMARY KEY (employee_id,attempt_id,receipt_digest),
    CONSTRAINT fk_image_evidence_attempt FOREIGN KEY (employee_id,attempt_id) REFERENCES app.image_attempt(employee_id,attempt_id),
    CONSTRAINT ck_image_evidence_receipt CHECK (receipt_digest ~ '^[0-9a-f]{64}$' AND length(provider_task_id) BETWEEN 1 AND 200)
);
COMMENT ON TABLE app.image_evidence IS '原始提交响应的最小证据，只追加，尝试号与摘要防止重复处理。';
COMMENT ON COLUMN app.image_evidence.employee_id IS '证据所属员工，须与原尝试一致。';
COMMENT ON COLUMN app.image_evidence.attempt_id IS '接收原始提交响应的尝试 UUID。';
COMMENT ON COLUMN app.image_evidence.provider_task_id IS '响应里的原单标识，保留前导零，仅供核实。';
COMMENT ON COLUMN app.image_evidence.receipt_digest IS '筛选后提交回执的 SHA-256 摘要。';
COMMENT ON COLUMN app.image_evidence.created_at IS '收到原始提交响应的时间，含时区，默认数据库当前时间。';

ALTER TABLE app.image_task ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.image_quota ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.image_attempt ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.image_evidence ENABLE ROW LEVEL SECURITY;

-- 仅后台核对事务设置 app.reconcile。停用后的权限缩减为未完成原单，不放开素材或记忆。
CREATE POLICY image_owner ON app.image_task TO pilot_app
    USING (employee_id=app.employee_id() AND (EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10)
        OR (current_setting('app.reconcile',true)='1' AND stage_code IN (20,30,40))))
    WITH CHECK (employee_id=app.employee_id() AND (EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10)
        OR (current_setting('app.reconcile',true)='1' AND stage_code IN (20,30,40,50))));
CREATE POLICY image_owner ON app.image_attempt TO pilot_app
    USING (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.image_task t WHERE t.employee_id=app.employee_id() AND t.task_id=image_attempt.task_id))
    WITH CHECK (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.image_task t WHERE t.employee_id=app.employee_id() AND t.task_id=image_attempt.task_id));
CREATE POLICY image_owner ON app.image_evidence TO pilot_app
    USING (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.image_attempt a WHERE a.employee_id=app.employee_id() AND a.attempt_id=image_evidence.attempt_id))
    WITH CHECK (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.image_attempt a WHERE a.employee_id=app.employee_id() AND a.attempt_id=image_evidence.attempt_id));
-- 额度仅通过本人预检和原子预占函数访问，不向运行账号直接授予表权限。

CREATE FUNCTION app.guard_image_task() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.employee_id IS DISTINCT FROM app.employee_id() OR NOT app.binding_active(NEW.auth_version)
        THEN RAISE EXCEPTION '生图授权已失效' USING ERRCODE='42501'; END IF;
        IF NEW.stage_code<>10 OR NEW.frozen_at IS NOT NULL OR NEW.execution_id IS NOT NULL
        THEN RAISE EXCEPTION '仅可登记新任务' USING ERRCODE='23514'; END IF;
        IF NEW.reference_asset_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM app.asset WHERE employee_id=NEW.employee_id AND asset_id=NEW.reference_asset_id
                AND sha256=NEW.reference_sha256)
        THEN RAISE EXCEPTION '参考素材或版本无效' USING ERRCODE='23503'; END IF;
        RETURN NEW;
    END IF;
    IF OLD.frozen_at IS NOT NULL OR OLD.stage_code=50
       OR NEW.poll_count<OLD.poll_count OR NEW.archive_count<OLD.archive_count
       OR (NEW.stage_code<>OLD.stage_code AND NOT (
           (OLD.stage_code=10 AND NEW.stage_code=20) OR
           (OLD.stage_code=20 AND NEW.stage_code=30) OR
           (OLD.stage_code=30 AND NEW.stage_code=40) OR
           (OLD.stage_code=40 AND NEW.stage_code=50 AND NEW.result_code=10) OR
           (OLD.stage_code IN (10,20,30) AND NEW.stage_code=50 AND NEW.result_code=20)))
    THEN RAISE EXCEPTION '任务不可重开或跳过阶段' USING ERRCODE='23514'; END IF;
    IF NEW.stage_code<>OLD.stage_code AND
       (OLD.execution_id IS NULL OR OLD.lease_until<=clock_timestamp())
    THEN RAISE EXCEPTION '未取得执行权或租约已过期' USING ERRCODE='23514'; END IF;
    IF NEW.stage_code=20 AND NOT EXISTS (
        SELECT 1 FROM app.image_attempt WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id)
    THEN RAISE EXCEPTION '未登记提交尝试' USING ERRCODE='23514'; END IF;
    IF (NEW.stage_code=40 OR (NEW.stage_code=30 AND NEW.result_code IS NULL)) AND NOT EXISTS (
        SELECT 1 FROM app.image_attempt WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id
            AND provider_task_id IS NOT NULL)
    THEN RAISE EXCEPTION '未绑定原单' USING ERRCODE='23514'; END IF;
    IF NEW.stage_code<>10 OR NEW.frozen_at IS NOT NULL THEN NEW.request_text:=NULL; END IF;
    IF NEW.stage_code=50 OR NEW.frozen_at IS NOT NULL THEN
        NEW.execution_id:=NULL; NEW.lease_until:=NULL; NEW.next_at:=NULL;
    END IF;
    NEW.version_no:=OLD.version_no+1;
    NEW.updated_at:=clock_timestamp();
    RETURN NEW;
END $$;
CREATE TRIGGER image_task_guard BEFORE INSERT OR UPDATE ON app.image_task
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_task();

CREATE FUNCTION app.freeze_image_tasks() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE app.image_task SET frozen_at=clock_timestamp()
    WHERE employee_id=NEW.employee_id AND stage_code=10 AND frozen_at IS NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER employee_binding_freeze_images AFTER UPDATE OF status_code ON app.employee_binding
    FOR EACH ROW WHEN (OLD.status_code IS DISTINCT FROM NEW.status_code AND NEW.status_code=20)
    EXECUTE FUNCTION app.freeze_image_tasks();

-- v3 的记忆与素材审计保留，新增生图提交、核对、额度动作。
CREATE OR REPLACE FUNCTION app.audit(p_request uuid, p_action integer, p_outcome integer,
                          p_object text, p_reason integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject_id bigint := app.employee_id();
    actor name := COALESCE(NULLIF(current_setting('role'), 'none'), session_user::text);
BEGIN
    IF actor = 'pilot_app' AND p_action NOT IN (10, 20, 40, 50, 60, 70, 80) THEN
        RAISE EXCEPTION '业务角色无权登记此动作' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.audit_event (request_id, employee_id, executor, audit_action_code,
                                 audit_outcome_code, object_id, reason_code, auth_version)
    VALUES (p_request, subject_id, actor, p_action, p_outcome, p_object, p_reason,
            (SELECT auth_version FROM app.employee_binding WHERE employee_id = subject_id));
END $$;

-- 内部计算单独验证四个上限，0 一律禁止。调用方传入锁定的额度和同一业务日。
CREATE FUNCTION app.image_limit(q app.image_quota, business_day date) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    tally record;
BEGIN
    IF q.employee_id IS NULL OR q.paused_at IS NOT NULL OR q.effective_at>clock_timestamp()
       OR ((q.day_amount IS NOT NULL OR q.month_amount IS NOT NULL) AND q.upper_cost IS NULL)
    THEN RETURN 50340; END IF;
    SELECT count(*) FILTER (WHERE business_date=business_day) AS today,
           count(*) AS this_month,
           COALESCE(sum(COALESCE(cost,reserved_cost)) FILTER (WHERE business_date=business_day),0) AS daily,
           COALESCE(sum(COALESCE(cost,reserved_cost)),0) AS monthly,
           bool_or(cost IS NULL AND reserved_cost IS NULL) AS unknown_monthly,
           bool_or(cost IS NULL AND reserved_cost IS NULL AND business_date=business_day) AS unknown_daily
    INTO tally FROM app.image_attempt
    WHERE employee_id=q.employee_id AND batch_id IS NOT NULL
        AND business_date>=date_trunc('month',business_day::timestamp)::date
        AND business_date<(date_trunc('month',business_day::timestamp)+interval '1 month')::date;
    IF (tally.unknown_daily AND q.day_amount IS NOT NULL) OR (tally.unknown_monthly AND q.month_amount IS NOT NULL)
    THEN RETURN 50340; END IF;
    IF tally.today+1>q.day_count OR tally.this_month+1>q.month_count OR q.day_amount=0 OR q.month_amount=0
        OR tally.daily+q.upper_cost>q.day_amount OR tally.monthly+q.upper_cost>q.month_amount
    THEN RETURN 42940; END IF;
    RETURN 200;
END $$;

CREATE FUNCTION app.check_image_quota() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    q app.image_quota;
BEGIN
    SELECT iq.* INTO q FROM app.image_quota iq JOIN app.employee_binding b USING(employee_id)
        WHERE iq.employee_id=app.employee_id() AND b.status_code=10;
    IF NOT FOUND THEN RETURN 50340; END IF;
    IF EXISTS (SELECT 1 FROM app.image_attempt WHERE employee_id=q.employee_id AND batch_id IS NOT NULL)
    THEN RETURN 42940; END IF;
    RETURN app.image_limit(q,(clock_timestamp() AT TIME ZONE q.business_zone)::date);
END $$;
COMMENT ON FUNCTION app.check_image_quota IS '本人真实生图额度只读预检，200 可进入排队，42940 上限或名额不足，50340 无法核算。';

CREATE FUNCTION app.reserve_image(p_task uuid,p_execution uuid,p_attempt uuid,p_account text,
                                p_node text,p_digest text,p_memory jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject bigint := app.employee_id();
    binding_version integer;
    job app.image_task;
    q app.image_quota;
    batch uuid;
    day_key date;
    decision integer;
    item jsonb;
BEGIN
    SELECT auth_version INTO binding_version FROM app.employee_binding
        WHERE employee_id=subject AND status_code=10 FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '当前生图授权失效' USING ERRCODE='42501'; END IF;
    SELECT * INTO job FROM app.image_task WHERE employee_id=subject AND task_id=p_task
        AND auth_version=binding_version AND stage_code=10 AND frozen_at IS NULL
        AND execution_id=p_execution AND lease_until>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '当前生图执行权失效' USING ERRCODE='42501'; END IF;
    -- 在同一短事务锁定有效生图版本。遗忘仍能删除正文，历史凭据只保留编号。
    FOR item IN SELECT jsonb_array_elements(p_memory) LOOP
        PERFORM 1 FROM app.memory_version m WHERE m.employee_id=subject AND m.status_code=20
            AND m.kind_code IN (20,30) AND m.memory_id=(item->>'memoryId')::bigint
            AND m.version_no=(item->>'versionNo')::integer
            AND item=jsonb_build_object('memoryId',m.memory_id::text,'versionNo',m.version_no) FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION '采用的记忆版本失效' USING ERRCODE='23514'; END IF;
    END LOOP;
    IF job.execution_mode_code=20 THEN
        IF (subject,job.input_type_code) NOT IN ((101,10),(102,20))
        THEN RETURN 42940; END IF;
        SELECT * INTO q FROM app.image_quota WHERE employee_id=subject FOR UPDATE;
        IF NOT FOUND THEN RETURN 50340; END IF;
        IF EXISTS (SELECT 1 FROM app.image_attempt WHERE employee_id=subject AND batch_id IS NOT NULL)
        THEN RETURN 42940; END IF;
        day_key:=(clock_timestamp() AT TIME ZONE q.business_zone)::date;
        decision:=app.image_limit(q,day_key);
        IF decision<>200 THEN RETURN decision; END IF;
        batch:='b74e82d1-358d-48ec-918e-923b7e246a70';
    ELSE
        day_key:=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date;
    END IF;
    INSERT INTO app.image_attempt(employee_id,task_id,attempt_id,account_ref,node_ref,request_digest,
        memory_refs,batch_id,business_date,currency,quota_version,reserved_cost)
    VALUES (subject,p_task,p_attempt,p_account,p_node,p_digest,p_memory,batch,day_key,'CNY',q.version_no,q.upper_cost);
    UPDATE app.image_task SET stage_code=20
    WHERE employee_id=subject AND task_id=p_task AND execution_id=p_execution AND lease_until>clock_timestamp()
        AND stage_code=10 AND frozen_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION '生图执行权已到期' USING ERRCODE='42501'; END IF;
    PERFORM app.audit(p_execution,60,10,p_task::text,NULL);
    IF batch IS NOT NULL THEN PERFORM app.audit(p_execution,80,10,p_attempt::text,NULL); END IF;
    RETURN 200;
END $$;
COMMENT ON FUNCTION app.reserve_image IS '按当前员工锁定授权和任务，真实模式再锁定日月共用额度。200 才取得一次提交资格，拒绝不占名额。';

CREATE FUNCTION app.guard_image_attempt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF OLD.employee_id IS DISTINCT FROM app.employee_id()
       OR (OLD.provider_task_id IS NOT NULL AND NEW.provider_task_id IS DISTINCT FROM OLD.provider_task_id)
       OR (OLD.cost IS NOT NULL AND NEW.cost IS DISTINCT FROM OLD.cost)
       OR (OLD.usage_data IS NOT NULL AND NEW.usage_data IS DISTINCT FROM OLD.usage_data)
    THEN RAISE EXCEPTION '原单和已确认用量不可重写' USING ERRCODE='23514'; END IF;
    IF NEW.provider_task_id IS DISTINCT FROM OLD.provider_task_id AND (
        NOT EXISTS (SELECT 1 FROM app.image_evidence WHERE employee_id=OLD.employee_id AND attempt_id=OLD.attempt_id
                    AND provider_task_id=NEW.provider_task_id)
        OR EXISTS (SELECT 1 FROM app.image_evidence WHERE employee_id=OLD.employee_id AND attempt_id=OLD.attempt_id
                   AND provider_task_id<>NEW.provider_task_id))
    THEN RAISE EXCEPTION '原单回执缺失或相互冲突' USING ERRCODE='23514'; END IF;
    IF NEW.cost IS DISTINCT FROM OLD.cost THEN
        IF NEW.batch_id IS NOT NULL AND NEW.cost>NEW.reserved_cost THEN
            UPDATE app.image_quota SET paused_at=clock_timestamp() WHERE employee_id=NEW.employee_id;
            PERFORM app.audit(gen_random_uuid(),80,30,NEW.attempt_id::text,50340);
        ELSE
            PERFORM app.audit(gen_random_uuid(),80,10,NEW.attempt_id::text,NULL);
        END IF;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER image_attempt_guard BEFORE UPDATE ON app.image_attempt
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_attempt();

-- 非告警类调整须显式升版，留存授权运维角色和员工范围，不改变已登记的原始额度版本。
CREATE FUNCTION app.track_image_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.paused_at IS NOT NULL AND OLD.paused_at IS NULL
       AND (to_jsonb(NEW)-'paused_at')=(to_jsonb(OLD)-'paused_at')
    THEN RETURN NEW; END IF;
    IF NEW.employee_id<>OLD.employee_id OR NEW.version_no<=OLD.version_no THEN
        RAISE EXCEPTION '修改生图额度须保留员工且提升版本' USING ERRCODE='23514';
    END IF;
    INSERT INTO app.audit_event(request_id,employee_id,executor,audit_action_code,audit_outcome_code,object_id,auth_version)
    SELECT gen_random_uuid(),employee_id,COALESCE(NULLIF(current_setting('role'),'none'),session_user::text),
        80,10,NEW.version_no::text,auth_version FROM app.employee_binding WHERE employee_id=NEW.employee_id;
    RETURN NEW;
END $$;
CREATE TRIGGER image_quota_track BEFORE UPDATE ON app.image_quota
    FOR EACH ROW EXECUTE FUNCTION app.track_image_quota();

-- 原有素材校验队列只面向启用员工。停用保全仅可在专用受限入口内登记。
CREATE OR REPLACE FUNCTION app.schedule_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    version_now integer;
BEGIN
    SELECT auth_version INTO version_now FROM app.employee_binding
    WHERE employee_id=NEW.employee_id AND status_code=10 FOR SHARE;
    IF NOT FOUND THEN
        IF current_setting('app.reconcile',true)='1' AND NEW.employee_id=app.employee_id()
            AND current_setting('app.archiving_asset',true)=NEW.public_id::text
        THEN RETURN NEW; END IF;
        RAISE EXCEPTION '员工未启用' USING ERRCODE='42501';
    END IF;
    INSERT INTO app.asset_check(employee_id,asset_id,auth_version)
    VALUES (NEW.employee_id,NEW.asset_id,version_now);
    RETURN NEW;
END $$;

CREATE FUNCTION app.archive_disabled_image(p_task uuid,p_execution uuid,p_asset bigint,p_public uuid,p_sha text,
                                         p_bytes integer,p_width integer,p_height integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject bigint := app.employee_id();
BEGIN
    PERFORM 1 FROM app.employee_binding WHERE employee_id=subject AND status_code=20 FOR SHARE;
    IF NOT FOUND OR current_setting('app.reconcile',true) IS DISTINCT FROM '1'
    THEN RAISE EXCEPTION '停用保全身份无效' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM app.image_task t JOIN app.image_attempt a USING(employee_id,task_id)
        WHERE t.employee_id=subject AND t.task_id=p_task AND t.stage_code=40 AND t.execution_id=p_execution
            AND t.lease_until>clock_timestamp() AND a.provider_task_id IS NOT NULL FOR UPDATE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION '停用保全执行权无效' USING ERRCODE='42501'; END IF;
    PERFORM set_config('app.archiving_asset',p_public::text,true);
    INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,byte_size,width,height)
    VALUES (subject,p_asset,p_public,p_sha,p_bytes,p_width,p_height);
    PERFORM set_config('app.archiving_asset','',true);
    UPDATE app.image_task SET stage_code=50,result_code=10,output_asset_id=p_asset,progress=100
        WHERE employee_id=subject AND task_id=p_task AND stage_code=40 AND execution_id=p_execution;
    PERFORM app.audit(p_execution,70,10,p_task::text,NULL);
    PERFORM app.audit(p_execution,50,10,p_asset::text,NULL);
END $$;
COMMENT ON FUNCTION app.archive_disabled_image IS '仅向停用员工已确认的归档中任务写入一份私有成品，不开放停用账号的素材读取。';

REVOKE ALL ON FUNCTION app.guard_image_task(),app.freeze_image_tasks(),app.track_image_quota(),app.image_limit(app.image_quota,date),
    app.check_image_quota(),app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb),app.guard_image_attempt(),
    app.archive_disabled_image(uuid,uuid,bigint,uuid,text,integer,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_image_quota(),app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb),
    app.archive_disabled_image(uuid,uuid,bigint,uuid,text,integer,integer,integer) TO pilot_app;
GRANT SELECT ON app.image_task,app.image_attempt,app.image_evidence TO pilot_app;
GRANT INSERT (employee_id,task_id,auth_version,session_key,event_key,output_no,fingerprint,model_id,
    execution_mode_code,input_type_code,request_text,reference_asset_id,reference_sha256,stage_code)
    ON app.image_task TO pilot_app;
GRANT UPDATE (stage_code,result_code,failure_code,output_asset_id,execution_id,lease_until,next_at,
    poll_count,archive_count,progress) ON app.image_task TO pilot_app;
GRANT UPDATE (provider_task_id,cost,usage_data) ON app.image_attempt TO pilot_app;
GRANT INSERT (employee_id,attempt_id,provider_task_id,receipt_digest) ON app.image_evidence TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (4);
