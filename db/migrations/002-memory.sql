-- 通过 migrate.sql 的同一事务执行。既有 v1 素材、绑定、作业和审计原样保留。
CREATE TABLE app.memory_event (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    session_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_memory_event PRIMARY KEY (employee_id, event_key),
    CONSTRAINT fk_memory_event_employee FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT ck_memory_event_key CHECK (event_key ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_memory_event_session CHECK (session_key ~ '^[0-9a-f]{64}$')
);
COMMENT ON TABLE app.memory_event IS '每名员工每次已处理输入的永久去重收据，不保存原文，删除记忆不删除收据。';
COMMENT ON COLUMN app.memory_event.employee_id IS '受认证的员工编号。';
COMMENT ON COLUMN app.memory_event.event_key IS '原始输入事件的稳定摘要，64 位小写十六进制。';
COMMENT ON COLUMN app.memory_event.session_key IS '原始会话的稳定摘要，64 位小写十六进制。';
COMMENT ON COLUMN app.memory_event.created_at IS '收据生成时间，默认数据库当前时间，含时区。';
CREATE INDEX idx_memory_event_session ON app.memory_event(employee_id, session_key);

CREATE TABLE app.memory_version (
    employee_id bigint NOT NULL,
    memory_id bigint NOT NULL,
    version_no integer NOT NULL,
    status_code smallint NOT NULL,
    kind_code smallint NOT NULL,
    topic_code smallint NOT NULL,
    category text NOT NULL DEFAULT '',
    platform text NOT NULL DEFAULT '',
    shop text NOT NULL DEFAULT '',
    purpose text NOT NULL DEFAULT '',
    product text NOT NULL DEFAULT '',
    rule_text text NOT NULL,
    support_count integer NOT NULL,
    oppose_count integer NOT NULL DEFAULT 0,
    miss_count integer NOT NULL DEFAULT 0,
    confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_memory_version PRIMARY KEY (employee_id, memory_id, version_no),
    CONSTRAINT fk_memory_version_employee FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT ck_memory_version_id CHECK (memory_id > 0 AND version_no > 0),
    CONSTRAINT ck_memory_version_status_code CHECK (status_code IN (10, 20, 30, 40)),
    CONSTRAINT ck_memory_version_kind_code CHECK (kind_code IN (10, 20, 30)),
    CONSTRAINT ck_memory_version_topic_code CHECK (topic_code IN (10, 20, 30, 40, 50, 60, 110, 120, 130, 140, 150, 160, 210, 220, 230)),
    CONSTRAINT ck_memory_version_kind_topic CHECK (
        (kind_code = 10 AND topic_code IN (10, 20, 30, 40, 50, 60))
        OR (kind_code = 20 AND topic_code IN (110, 120, 130, 140, 150, 160))
        OR (kind_code = 30 AND topic_code IN (210, 220, 230))
    ),
    CONSTRAINT ck_memory_version_scope CHECK (
        greatest(length(category), length(platform), length(shop), length(purpose), length(product)) <= 96
    ),
    CONSTRAINT ck_memory_version_text CHECK (length(rule_text) <= 1200 AND rule_text ~ '[^[:space:]]'),
    CONSTRAINT ck_memory_version_counts CHECK (support_count >= 0 AND oppose_count >= 0 AND miss_count >= 0)
);
COMMENT ON TABLE app.memory_version IS '一行是一条员工记忆的一个版本。改写正文须另建版本。';
COMMENT ON COLUMN app.memory_version.employee_id IS '规则所属员工编号。';
COMMENT ON COLUMN app.memory_version.memory_id IS '员工内唯一的正整数记忆编号，同一规则跨版本沿用。';
COMMENT ON COLUMN app.memory_version.version_no IS '该员工此记忆的正整数版本号。';
COMMENT ON COLUMN app.memory_version.status_code IS '记忆版本状态。10=待观察，20=生效，30=停用，40=已被替代。无默认值，不能为空。';
COMMENT ON COLUMN app.memory_version.kind_code IS '记忆类型。10=个人，20=生图，30=失真提醒。无默认值，不能为空。';
COMMENT ON COLUMN app.memory_version.topic_code IS '记忆主题。10=清单顺序，20=统计方式，30=回答格式，40=回答语言，50=回答长短，60=标题风格，110=背景，120=光线，130=构图，140=道具，150=色调，160=文字区，210=刻度核对，220=形状核对，230=颜色核对。无默认值，不能为空。';
COMMENT ON COLUMN app.memory_version.category IS '适用品类，默认空串表示不限。';
COMMENT ON COLUMN app.memory_version.platform IS '适用平台，默认空串表示不限。';
COMMENT ON COLUMN app.memory_version.shop IS '适用店铺，默认空串表示不限。';
COMMENT ON COLUMN app.memory_version.purpose IS '适用用途，默认空串表示不限。';
COMMENT ON COLUMN app.memory_version.product IS '适用商品，默认空串表示不限。';
COMMENT ON COLUMN app.memory_version.rule_text IS '通过过滤的单项规则正文，最长 1200 字符。';
COMMENT ON COLUMN app.memory_version.support_count IS '有效支持次数，不因召回而增加。';
COMMENT ON COLUMN app.memory_version.oppose_count IS '反对次数，默认 0 次。';
COMMENT ON COLUMN app.memory_version.miss_count IS '用户指出未遵守规则的次数，默认 0 次。';
COMMENT ON COLUMN app.memory_version.confirmed_at IS '最近确认时间，默认数据库当前时间，含时区，决定观察期。';
COMMENT ON COLUMN app.memory_version.created_at IS '版本登记时间，默认数据库当前时间，含时区。';
COMMENT ON CONSTRAINT ck_memory_version_kind_topic ON app.memory_version IS '个人、生图与失真提醒分别使用本类主题，不允许混搭。';
COMMENT ON CONSTRAINT ck_memory_version_scope ON app.memory_version IS '每个场景字段最多 96 个字符，使五列即使全为四字节字符也能建组合唯一索引。';
CREATE UNIQUE INDEX ux_memory_version_state ON app.memory_version (employee_id, memory_id, status_code)
    WHERE status_code IN (10, 20);
CREATE UNIQUE INDEX ux_memory_version_scope ON app.memory_version
    (employee_id, kind_code, topic_code, category, platform, shop, purpose, product, status_code)
    WHERE status_code IN (10, 20);
COMMENT ON INDEX app.ux_memory_version_state IS '每条记忆至多一版生效和一版待观察，可保留多版历史。';
COMMENT ON INDEX app.ux_memory_version_scope IS '同一员工、同一适用范围和主题内，待观察与生效的规则各自唯一。';
CREATE INDEX idx_memory_version_pending ON app.memory_version (employee_id, confirmed_at) WHERE status_code = 10;

CREATE TABLE app.memory_evidence (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    memory_id bigint NOT NULL,
    version_no integer NOT NULL,
    basis_key text NOT NULL,
    excerpt text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_memory_evidence PRIMARY KEY (employee_id, event_key, memory_id),
    CONSTRAINT fk_memory_evidence_event FOREIGN KEY (employee_id, event_key)
        REFERENCES app.memory_event(employee_id, event_key),
    CONSTRAINT fk_memory_evidence_version FOREIGN KEY (employee_id, memory_id, version_no)
        REFERENCES app.memory_version(employee_id, memory_id, version_no) ON DELETE CASCADE,
    CONSTRAINT ck_memory_evidence_basis CHECK (basis_key ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_memory_evidence_excerpt CHECK (length(excerpt) <= 2000 AND excerpt ~ '[^[:space:]]')
);
COMMENT ON TABLE app.memory_evidence IS '原始事件对一条记忆的一次依据。一个事件可以分别支持不同规则。';
COMMENT ON COLUMN app.memory_evidence.employee_id IS '依据所属员工编号，须与事件、版本一致。';
COMMENT ON COLUMN app.memory_evidence.event_key IS '员工内原始事件摘要，引用去重收据。';
COMMENT ON COLUMN app.memory_evidence.memory_id IS '此事件支持或纠正的记忆编号。';
COMMENT ON COLUMN app.memory_evidence.version_no IS '此依据对应的记忆版本。';
COMMENT ON COLUMN app.memory_evidence.basis_key IS '用于跨会话或跨商品印证的摘要，64 位小写十六进制。';
COMMENT ON COLUMN app.memory_evidence.excerpt IS '经脱敏的本人原话摘录，最长 2000 字符。默认 NULL 表示未保留或已清理。';
COMMENT ON COLUMN app.memory_evidence.created_at IS '依据登记时间，默认数据库当前时间，含时区。';
CREATE INDEX idx_memory_evidence_basis ON app.memory_evidence (employee_id, memory_id, version_no, basis_key);
CREATE INDEX idx_memory_evidence_excerpt ON app.memory_evidence (employee_id, created_at) WHERE excerpt IS NOT NULL;

CREATE TABLE app.memory_use (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    memory_id bigint NOT NULL,
    version_no integer NOT NULL,
    template_version integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_memory_use PRIMARY KEY (employee_id, event_key, memory_id),
    CONSTRAINT fk_memory_use_event FOREIGN KEY (employee_id, event_key)
        REFERENCES app.memory_event(employee_id, event_key),
    CONSTRAINT fk_memory_use_version FOREIGN KEY (employee_id, memory_id, version_no)
        REFERENCES app.memory_version(employee_id, memory_id, version_no) ON DELETE CASCADE,
    CONSTRAINT ck_memory_use_template CHECK (template_version > 0)
);
COMMENT ON TABLE app.memory_use IS '一次输入实际使用的单条记忆版本。只保留引用，不复制规则或正文。';
COMMENT ON COLUMN app.memory_use.employee_id IS '本次召回所属员工编号。';
COMMENT ON COLUMN app.memory_use.event_key IS '本次输入事件摘要，引用去重收据。';
COMMENT ON COLUMN app.memory_use.memory_id IS '本次实际使用的记忆编号。';
COMMENT ON COLUMN app.memory_use.version_no IS '使用时实际生效的版本号。';
COMMENT ON COLUMN app.memory_use.template_version IS '生成本次上下文的正整数模板版本。';
COMMENT ON COLUMN app.memory_use.created_at IS '召回时间，默认数据库当前时间，含时区。';
CREATE INDEX idx_memory_use_version ON app.memory_use (employee_id, memory_id, version_no, created_at);

CREATE TABLE app.memory_withdrawal (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    memory_id bigint NOT NULL,
    version_no integer NOT NULL,
    withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_memory_withdrawal PRIMARY KEY (employee_id, event_key, memory_id),
    CONSTRAINT fk_memory_withdrawal_event FOREIGN KEY (employee_id, event_key)
        REFERENCES app.memory_event(employee_id, event_key),
    CONSTRAINT ck_memory_withdrawal_ids CHECK (memory_id > 0 AND version_no > 0)
);
COMMENT ON TABLE app.memory_withdrawal IS '原始事件中已撤回的单项规则。独立于被删除的版本，仅保留编号与时间。';
COMMENT ON COLUMN app.memory_withdrawal.employee_id IS '执行遗忘的员工编号。';
COMMENT ON COLUMN app.memory_withdrawal.event_key IS '该项规则原始依据的事件摘要。';
COMMENT ON COLUMN app.memory_withdrawal.memory_id IS '已删除的记忆编号，不能因同事件另一项仍有效而恢复。';
COMMENT ON COLUMN app.memory_withdrawal.version_no IS '已删除的依据对应的历史版本号。';
COMMENT ON COLUMN app.memory_withdrawal.withdrawn_at IS '撤回时间，默认数据库当前时间，含时区。';

-- 五张私有表使用同一归属条件。停用后不接受旧会话，即使其事务仍提供员工编号。
DO $$
DECLARE
    resource text;
BEGIN
    FOREACH resource IN ARRAY ARRAY['memory_event','memory_version','memory_evidence','memory_use','memory_withdrawal']
    LOOP
        EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', resource);
        EXECUTE format('CREATE POLICY memory_owner ON app.%I TO pilot_app
            USING (employee_id = app.employee_id() AND EXISTS (
                SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code = 10))
            WITH CHECK (employee_id = app.employee_id() AND EXISTS (
                SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code = 10))',
            resource);
    END LOOP;
END $$;

-- 先取得来源事件行锁，再核查撤回记录。版本外键防止与并发删除交错留下孤立证据。
CREATE FUNCTION app.check_memory_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.employee_id IS DISTINCT FROM app.employee_id() THEN
        RAISE EXCEPTION '依据不属于本次授权' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM app.memory_event WHERE employee_id=NEW.employee_id AND event_key=NEW.event_key FOR UPDATE;
    IF EXISTS (SELECT 1 FROM app.memory_withdrawal
               WHERE employee_id=NEW.employee_id AND event_key=NEW.event_key AND memory_id=NEW.memory_id)
    THEN RAISE EXCEPTION '已撤回的依据不能重新加入' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER memory_evidence_check BEFORE INSERT ON app.memory_evidence
    FOR EACH ROW EXECUTE FUNCTION app.check_memory_evidence();

-- 外键级联触发此逻辑。对每一条实际删除的依据生成撤回标记，禁止遗忘依赖业务代码的调用顺序。
CREATE FUNCTION app.withdraw_memory_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM 1 FROM app.memory_event WHERE employee_id=OLD.employee_id AND event_key=OLD.event_key FOR UPDATE;
    INSERT INTO app.memory_withdrawal(employee_id,event_key,memory_id,version_no)
    VALUES (OLD.employee_id, OLD.event_key, OLD.memory_id, OLD.version_no)
    ON CONFLICT (employee_id,event_key,memory_id) DO NOTHING;
    -- 同一句话可能支持多项规则。清空共用的摘录，不删除同事件的其他记忆或依据。
    UPDATE app.memory_evidence SET excerpt=NULL
    WHERE employee_id=OLD.employee_id AND event_key=OLD.event_key AND excerpt IS NOT NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER memory_evidence_withdraw AFTER DELETE ON app.memory_evidence
    FOR EACH ROW EXECUTE FUNCTION app.withdraw_memory_evidence();

-- 从 v1 的授权变更记录恢复已有停用时间。没有记录时从升级时起算，此前不存在记忆表。
ALTER TABLE app.employee_binding ADD COLUMN disabled_at timestamptz;
COMMENT ON COLUMN app.employee_binding.disabled_at IS '本次连续停用的起点，含时区。默认 NULL 表示启用。';
UPDATE app.employee_binding b SET disabled_at = COALESCE((
    SELECT max(e.occurred_at) FROM app.audit_event e
    WHERE e.employee_id=b.employee_id AND e.auth_version=b.auth_version AND e.audit_action_code=30
), clock_timestamp()) WHERE status_code=20;
ALTER TABLE app.employee_binding ADD CONSTRAINT ck_employee_binding_disabled_at
    CHECK ((status_code = 20) = (disabled_at IS NOT NULL));

-- 仅由受限清理入口或重新启用触发器调用，外部角色不能指定要清理的员工。
CREATE FUNCTION app.prune_employee_memory(p_employee bigint, p_disabled_at timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    removed integer;
    cleared integer;
    cutoff timestamptz := clock_timestamp();
BEGIN
    DELETE FROM app.memory_version WHERE employee_id=p_employee AND
        (p_disabled_at <= cutoff - interval '168 hours'
         OR (status_code=10 AND confirmed_at <= cutoff - interval '720 hours'));
    GET DIAGNOSTICS removed = ROW_COUNT;
    UPDATE app.memory_evidence SET excerpt=NULL
    WHERE employee_id=p_employee AND excerpt IS NOT NULL AND created_at <= cutoff - interval '720 hours';
    GET DIAGNOSTICS cleared = ROW_COUNT;
    IF removed + cleared > 0 THEN
        INSERT INTO app.audit_event(request_id,employee_id,executor,audit_action_code,audit_outcome_code,object_id,auth_version)
        SELECT gen_random_uuid(),employee_id,COALESCE(NULLIF(current_setting('role'),'none'),session_user::text),
               40,10,employee_id::text,auth_version FROM app.employee_binding WHERE employee_id=p_employee;
    END IF;
    RETURN removed + cleared;
END $$;

CREATE FUNCTION app.prune_memory() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    binding record;
    total integer := 0;
BEGIN
    FOR binding IN SELECT employee_id,disabled_at FROM app.employee_binding ORDER BY employee_id FOR SHARE LOOP
        total := total + app.prune_employee_memory(binding.employee_id,binding.disabled_at);
    END LOOP;
    RETURN total;
END $$;
COMMENT ON FUNCTION app.prune_memory IS '按绑定逐员工清理停用满 7 天的记忆、30 天未确认的观察版本和过期摘录，返回直接处理的行数。';

CREATE FUNCTION app.track_memory_retention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.status_code=20 THEN
        NEW.disabled_at := clock_timestamp();
    ELSIF NEW.status_code=10 THEN
        -- 停机期间可能错过定期作业，恢复授权前必须执行原停用周期的清理。
        PERFORM app.prune_employee_memory(OLD.employee_id, OLD.disabled_at);
        NEW.disabled_at := NULL;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER employee_binding_retention BEFORE UPDATE OF status_code ON app.employee_binding
    FOR EACH ROW WHEN (OLD.status_code IS DISTINCT FROM NEW.status_code)
    EXECUTE FUNCTION app.track_memory_retention();

-- v1 限制业务角色的审计类型。本次只增加 40 记忆变更，保持签名与原有日志结构。
CREATE OR REPLACE FUNCTION app.audit(p_request uuid, p_action integer, p_outcome integer,
                          p_object text, p_reason integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject_id bigint := app.employee_id();
    -- 测试和运维可显式 SET ROLE，普通服务连接则按登录角色记账。
    actor name := COALESCE(NULLIF(current_setting('role'), 'none'), session_user::text);
BEGIN
    IF actor = 'pilot_app' AND p_action NOT IN (10, 20, 40, 50) THEN
        RAISE EXCEPTION '业务角色无权登记此动作' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.audit_event (request_id, employee_id, executor, audit_action_code,
                                 audit_outcome_code, object_id, reason_code, auth_version)
    VALUES (p_request, subject_id, actor, p_action, p_outcome, p_object, p_reason,
            (SELECT auth_version FROM app.employee_binding WHERE employee_id = subject_id));
END $$;

REVOKE ALL ON FUNCTION app.check_memory_evidence(), app.withdraw_memory_evidence(),
    app.prune_employee_memory(bigint,timestamptz), app.prune_memory(), app.track_memory_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prune_memory() TO pilot_worker;
GRANT SELECT, INSERT ON app.memory_event, app.memory_version, app.memory_evidence,
    app.memory_use, app.memory_withdrawal TO pilot_app;
GRANT DELETE, UPDATE (status_code,support_count,oppose_count,miss_count,confirmed_at)
    ON app.memory_version TO pilot_app;
INSERT INTO app.schema_migration (version_no) VALUES (2);
