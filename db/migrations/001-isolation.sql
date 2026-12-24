-- 只由 migrate.sql 在 pilot_owner 事务中加载。本阶段无任何真实生成任务。
CREATE TABLE app.schema_migration (
    version_no integer CONSTRAINT pk_schema_migration PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE app.schema_migration IS '每行记录一个已完整应用的迁移版本。';
COMMENT ON COLUMN app.schema_migration.version_no IS '迁移脚本的递增版本号。';
COMMENT ON COLUMN app.schema_migration.applied_at IS '版本应用时间，默认数据库当前时间，含时区。';

CREATE TABLE app.employee_binding (
    employee_id bigint CONSTRAINT pk_employee_binding PRIMARY KEY,
    slot_code smallint NOT NULL,
    status_code smallint NOT NULL,
    auth_version integer NOT NULL DEFAULT 1,
    CONSTRAINT uq_employee_binding_slot UNIQUE (slot_code),
    CONSTRAINT ck_employee_binding_slot_code CHECK (slot_code IN (10, 20)),
    CONSTRAINT ck_employee_binding_status_code CHECK (status_code IN (10, 20)),
    CONSTRAINT ck_employee_binding_auth_version CHECK (auth_version > 0)
);
COMMENT ON TABLE app.employee_binding IS '每名员工绑定一个工作区，供入口和受限调度读取，不存登录凭据。';
COMMENT ON COLUMN app.employee_binding.employee_id IS '受信后台分配的员工内部编号。';
COMMENT ON COLUMN app.employee_binding.slot_code IS '工作区。10=A，20=B。无默认值，不能为空。';
COMMENT ON COLUMN app.employee_binding.status_code IS '账号状态。10=启用，20=停用。无默认值，不能为空。';
COMMENT ON COLUMN app.employee_binding.auth_version IS '授权版本从 1 开始，每次启用或停用递增。';
INSERT INTO app.employee_binding (employee_id, slot_code, status_code) VALUES (101, 10, 10), (102, 20, 10);

CREATE TABLE app.asset (
    employee_id bigint NOT NULL,
    asset_id bigint NOT NULL,
    public_id uuid NOT NULL,
    sha256 text NOT NULL,
    byte_size integer NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_asset PRIMARY KEY (employee_id, asset_id),
    CONSTRAINT fk_asset_employee FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT uq_asset_public_id UNIQUE (public_id),
    CONSTRAINT ck_asset_id CHECK (asset_id > 0),
    CONSTRAINT ck_asset_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_asset_dimensions CHECK (byte_size > 0 AND width > 0 AND height > 0)
);
COMMENT ON TABLE app.asset IS '一行对应一份私有 PNG 的不可变素材索引，文件由业务后台保管。';
COMMENT ON COLUMN app.asset.employee_id IS '所属员工，由已认证的后台事务指定。';
COMMENT ON COLUMN app.asset.asset_id IS '员工范围内唯一的素材编号。';
COMMENT ON COLUMN app.asset.public_id IS '全局唯一的对外素材标识，访问时仍须校验归属。';
COMMENT ON COLUMN app.asset.sha256 IS '后台校验后的 PNG 文件 SHA-256 摘要，64 个小写十六进制字符。';
COMMENT ON COLUMN app.asset.byte_size IS 'PNG 文件长度，单位字节。';
COMMENT ON COLUMN app.asset.width IS '素材宽度，单位像素。';
COMMENT ON COLUMN app.asset.height IS '素材高度，单位像素。';
COMMENT ON COLUMN app.asset.created_at IS '索引登记时间，默认数据库当前时间，含时区。';

CREATE TABLE app.asset_check (
    employee_id bigint NOT NULL,
    asset_id bigint NOT NULL,
    auth_version integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    checked_at timestamptz,
    execution_id uuid,
    frozen_at timestamptz,
    CONSTRAINT pk_asset_check PRIMARY KEY (employee_id, asset_id),
    CONSTRAINT fk_asset_check_asset FOREIGN KEY (employee_id, asset_id)
        REFERENCES app.asset(employee_id, asset_id),
    CONSTRAINT uq_asset_check_execution UNIQUE (execution_id),
    CONSTRAINT ck_asset_check_version CHECK (auth_version > 0),
    CONSTRAINT ck_asset_check_state CHECK ((checked_at IS NULL) = (execution_id IS NULL)
        AND (frozen_at IS NULL OR checked_at IS NULL))
);
COMMENT ON TABLE app.asset_check IS '每份素材唯一的模拟核验任务，只核对索引，不访问文件或服务商。';
COMMENT ON COLUMN app.asset_check.employee_id IS '所属员工，沿用素材归属。';
COMMENT ON COLUMN app.asset_check.asset_id IS '待核验素材的员工内编号。';
COMMENT ON COLUMN app.asset_check.auth_version IS '登记时的授权版本，授权变更后不可替换。';
COMMENT ON COLUMN app.asset_check.created_at IS '登记时间，默认数据库当前时间，含时区。';
COMMENT ON COLUMN app.asset_check.checked_at IS '模拟核验完成时间，含时区。默认 NULL 表示未完成。';
COMMENT ON COLUMN app.asset_check.execution_id IS '唯一执行编号，同时为审计请求号。默认 NULL 表示尚未完成。';
COMMENT ON COLUMN app.asset_check.frozen_at IS '停用时冻结的时间，含时区。默认 NULL 表示未冻结。重新启用后不清除。';
COMMENT ON CONSTRAINT ck_asset_check_state ON app.asset_check IS '执行编号与完成时间同时记录，冻结的任务不能完成。';
CREATE INDEX idx_asset_check_pending ON app.asset_check (employee_id, auth_version, created_at, asset_id)
    WHERE checked_at IS NULL AND frozen_at IS NULL;

CREATE TABLE app.audit_event (
    event_id uuid DEFAULT gen_random_uuid() CONSTRAINT pk_audit_event PRIMARY KEY,
    request_id uuid NOT NULL,
    employee_id bigint,
    executor name NOT NULL,
    audit_action_code smallint NOT NULL,
    audit_outcome_code smallint NOT NULL,
    object_id text,
    reason_code integer,
    auth_version integer,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT fk_audit_event_employee FOREIGN KEY (employee_id) REFERENCES app.employee_binding(employee_id),
    CONSTRAINT ck_audit_event_audit_action_code CHECK (audit_action_code IN (10,20,30,40,50,60,70,80,90,100)),
    CONSTRAINT ck_audit_event_audit_outcome_code CHECK (audit_outcome_code IN (10,20,30,40)),
    CONSTRAINT ck_audit_event_object CHECK (object_id ~ '^([0-9]{1,19}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$'),
    CONSTRAINT ck_audit_event_reason_code CHECK (reason_code IN
        (40001,40020,40030,40101,40301,40401,40901,40902,40910,42901,42940,50001,50301,50340)),
    CONSTRAINT ck_audit_event_subject CHECK (employee_id IS NOT NULL OR
        (audit_action_code = 10 AND audit_outcome_code IN (20,30) AND object_id IS NULL))
);
COMMENT ON TABLE app.audit_event IS '安全审计台账，每行是一次操作结果。独立授权查阅，运行角色不可读取、更新或删除。';
COMMENT ON COLUMN app.audit_event.event_id IS '全局唯一事件标识，默认数据库生成 UUID。';
COMMENT ON COLUMN app.audit_event.request_id IS '入口请求号、授权变更号或作业执行号。';
COMMENT ON COLUMN app.audit_event.employee_id IS '操作者或作业所属员工。仅无法识别主体的失败登录允许 NULL。';
COMMENT ON COLUMN app.audit_event.executor IS '实际执行操作的数据库角色名，由数据库推导。';
COMMENT ON COLUMN app.audit_event.audit_action_code IS '审计动作。10=登录，20=退出，30=权限变更，40=记忆变更，50=素材访问，60=生图提交，70=原单核对，80=额度与结算，90=运维变更，100=审计查阅。无默认值，不能为空。';
COMMENT ON COLUMN app.audit_event.audit_outcome_code IS '审计结果。10=成功，20=拒绝，30=异常，40=待核对。无默认值，不能为空。';
COMMENT ON COLUMN app.audit_event.object_id IS '操作对象的数字编号或 UUID，无对象时默认 NULL，不保存路径。';
COMMENT ON COLUMN app.audit_event.reason_code IS '业务原因。40001=字段错误或缺失，40020=素材格式或尺寸不符合要求，40030=模型不支持当前参数组合，40101=未登录或登录过期，40301=当前账号无此功能权限，40401=对象不存在或不属于本人，40901=重复键参数冲突，40902=编辑版本过期，40910=本人记忆已停用，42901=操作过频，42940=员工日月上限或验收名额不足，50001=服务内部异常，50301=服务暂不可用，50340=无法核算额度。默认 NULL 表示无错误。';
COMMENT ON COLUMN app.audit_event.auth_version IS '执行时的授权版本，未识别主体时为 NULL。';
COMMENT ON COLUMN app.audit_event.occurred_at IS '事件发生时间，默认数据库当前时间，含时区。';
COMMENT ON CONSTRAINT ck_audit_event_subject ON app.audit_event IS '匿名记录只能用于未识别主体的登录拒绝或异常。';
CREATE INDEX idx_audit_event_request ON app.audit_event(request_id);

-- 身份缺失时 current_setting 返回 NULL，事务结束后也可能是空串，两者一律拒绝。
CREATE FUNCTION app.employee_id() RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT NULLIF(current_setting('app.employee_id', true), '')::bigint $$;

-- 运行角色没有绑定表 UPDATE 权限。只允许锁住当前事务员工的有效授权，不能代查他人。
CREATE FUNCTION app.binding_active(p_version integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM 1 FROM app.employee_binding
    WHERE employee_id = app.employee_id() AND status_code = 10 AND auth_version = p_version
    FOR SHARE;
    RETURN FOUND;
END $$;
COMMENT ON FUNCTION app.binding_active IS '核对当前员工是否启用且授权版本一致。成功时保持共享行锁到当前短事务结束。';

ALTER TABLE app.asset ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY asset_owner ON app.asset TO pilot_app
    USING (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code = 10))
    WITH CHECK (employee_id = app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id = app.employee_id() AND b.status_code = 10));
-- 作业与审计表不对运行角色开放直接访问，受限函数显式校验归属和授权版本。

CREATE FUNCTION app.audit(p_request uuid, p_action integer, p_outcome integer,
                          p_object text, p_reason integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject_id bigint := app.employee_id();
    -- 测试和运维可显式 SET ROLE，普通服务连接则按登录角色记账。
    actor name := COALESCE(NULLIF(current_setting('role'), 'none'), session_user::text);
BEGIN
    IF actor = 'pilot_app' AND p_action NOT IN (10, 20, 50) THEN
        RAISE EXCEPTION '业务角色无权登记此动作' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.audit_event (request_id, employee_id, executor, audit_action_code,
                                 audit_outcome_code, object_id, reason_code, auth_version)
    VALUES (p_request, subject_id, actor, p_action, p_outcome, p_object, p_reason,
            (SELECT auth_version FROM app.employee_binding WHERE employee_id = subject_id));
END $$;
COMMENT ON FUNCTION app.audit IS '同事务追加审计。只接收请求号、动作、结果、脱敏对象编号和业务原因码。';

CREATE FUNCTION app.change_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF (NEW.employee_id, NEW.slot_code) IS DISTINCT FROM (OLD.employee_id, OLD.slot_code) THEN
        RAISE EXCEPTION '试点账号不可重新绑定';
    END IF;
    NEW.auth_version := OLD.auth_version;
    IF NEW.status_code IS DISTINCT FROM OLD.status_code THEN
        NEW.auth_version := OLD.auth_version + 1;
        IF NEW.status_code = 20 THEN
            UPDATE app.asset_check SET frozen_at = clock_timestamp()
            WHERE employee_id = OLD.employee_id AND frozen_at IS NULL AND checked_at IS NULL;
        END IF;
        INSERT INTO app.audit_event (request_id, employee_id, executor, audit_action_code,
                                     audit_outcome_code, object_id, auth_version)
        VALUES (gen_random_uuid(), NEW.employee_id, COALESCE(NULLIF(current_setting('role'), 'none'), session_user::text),
                30, 10, NEW.employee_id::text, NEW.auth_version);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER employee_binding_change BEFORE UPDATE ON app.employee_binding
    FOR EACH ROW EXECUTE FUNCTION app.change_binding();

CREATE FUNCTION app.schedule_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    version_now integer;
BEGIN
    -- 与停用更新互斥。停用在先则整个素材登记回滚，登记在先则停用时冻结。
    SELECT auth_version INTO version_now FROM app.employee_binding
    WHERE employee_id = NEW.employee_id AND status_code = 10 FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION '员工未启用' USING ERRCODE = '42501';
    END IF;
    INSERT INTO app.asset_check(employee_id, asset_id, auth_version)
    VALUES (NEW.employee_id, NEW.asset_id, version_now);
    RETURN NEW;
END $$;
CREATE TRIGGER asset_schedule AFTER INSERT ON app.asset
    FOR EACH ROW EXECUTE FUNCTION app.schedule_check();

CREATE FUNCTION app.check_next(p_version integer, p_execution uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject_id bigint := app.employee_id();
    target_id bigint;
BEGIN
    -- 先锁授权再锁任务。核验仅检查不可变索引及其归属，单事务完成，没有网络副作用。
    IF NOT app.binding_active(p_version) THEN RETURN false; END IF;

    SELECT j.asset_id INTO target_id
    FROM app.asset_check j
    JOIN app.asset a ON (a.employee_id, a.asset_id) = (j.employee_id, j.asset_id)
    WHERE j.employee_id = subject_id AND j.auth_version = p_version
      AND j.frozen_at IS NULL AND j.checked_at IS NULL
      AND a.width > 0 AND a.height > 0 AND a.byte_size > 0 AND length(a.sha256) = 64
    ORDER BY j.created_at, j.asset_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
    IF NOT FOUND THEN RETURN false; END IF;

    UPDATE app.asset_check SET checked_at = clock_timestamp(), execution_id = p_execution
    WHERE employee_id = subject_id AND asset_id = target_id AND auth_version = p_version
      AND frozen_at IS NULL AND checked_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION '核验领取状态变化'; END IF;
    PERFORM app.audit(p_execution, 50, 10, target_id::text, NULL);
    RETURN true;
END $$;
COMMENT ON FUNCTION app.check_next IS '对当前已启用员工领取并模拟核验至多一份素材索引，成功和审计同事务提交。';

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO pilot_app, pilot_worker;
GRANT SELECT (employee_id, slot_code, status_code, auth_version) ON app.employee_binding TO pilot_app;
GRANT SELECT (employee_id, status_code, auth_version) ON app.employee_binding TO pilot_worker;
GRANT SELECT, INSERT ON app.asset TO pilot_app;
GRANT EXECUTE ON FUNCTION app.employee_id(), app.binding_active(integer),
    app.audit(uuid, integer, integer, text, integer) TO pilot_app;
GRANT EXECUTE ON FUNCTION app.check_next(integer, uuid) TO pilot_worker;
INSERT INTO app.schema_migration (version_no) VALUES (1);
