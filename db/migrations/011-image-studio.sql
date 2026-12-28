-- 旧任务保持方形默认值，不创建待检查记录。第一张参考图保留在原任务上。
ALTER TABLE app.image_task
    ADD COLUMN aspect_ratio_code smallint NOT NULL DEFAULT 10,
    ADD COLUMN archive_recovery_count integer NOT NULL DEFAULT 0,
    ADD CONSTRAINT ck_image_task_aspect_ratio_code CHECK (aspect_ratio_code IN (10,20,30,40,50,60,70,80,90,100,110,120,130)),
    ADD CONSTRAINT ck_image_task_archive_recovery CHECK (archive_recovery_count BETWEEN 0 AND 3);
COMMENT ON COLUMN app.image_task.aspect_ratio_code IS '画面宽高比。10=1:1，20=16:9，30=9:16，40=4:3，50=3:4，60=3:2，70=2:3，80=5:4，90=4:5，100=2:1，110=1:2，120=21:9，130=9:21。默认 10，不能为空。';
COMMENT ON COLUMN app.image_task.archive_recovery_count IS '原单归档自动恢复次数，上限 3 次，默认 0，不能为空。';
GRANT INSERT (aspect_ratio_code), UPDATE (archive_recovery_count) ON app.image_task TO pilot_app;

CREATE FUNCTION app.guard_image_options() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.aspect_ratio_code<>OLD.aspect_ratio_code OR
       (NEW.archive_recovery_count<>OLD.archive_recovery_count AND
        (OLD.stage_code<>40 OR NEW.stage_code<>40 OR NEW.archive_recovery_count<>OLD.archive_recovery_count+1))
    THEN RAISE EXCEPTION '登记后不能修改比例，仅归档中可逐次登记恢复' USING ERRCODE='23514'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_image_options() FROM PUBLIC;
CREATE TRIGGER image_options_guard BEFORE UPDATE OF aspect_ratio_code,archive_recovery_count ON app.image_task
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_options();

CREATE TABLE app.image_reference (
    employee_id bigint NOT NULL,
    task_id uuid NOT NULL,
    position_no smallint NOT NULL,
    asset_id bigint NOT NULL,
    sha256 text NOT NULL,
    CONSTRAINT pk_image_reference PRIMARY KEY (employee_id,task_id,position_no),
    CONSTRAINT uq_image_reference_asset UNIQUE (employee_id,task_id,asset_id),
    CONSTRAINT fk_image_reference_task FOREIGN KEY (employee_id,task_id) REFERENCES app.image_task(employee_id,task_id),
    CONSTRAINT fk_image_reference_asset FOREIGN KEY (employee_id,asset_id) REFERENCES app.asset(employee_id,asset_id),
    CONSTRAINT ck_image_reference_position CHECK (position_no IN (2,3)),
    CONSTRAINT ck_image_reference_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$')
);
COMMENT ON TABLE app.image_reference IS '同一员工生图任务的附加参考图，随新任务按顺序写入，登记后只读。';
COMMENT ON COLUMN app.image_reference.employee_id IS '所属员工编号，与任务及素材归属一致。无默认值，不能为空。';
COMMENT ON COLUMN app.image_reference.task_id IS '本员工的生图任务编号。无默认值，不能为空。';
COMMENT ON COLUMN app.image_reference.position_no IS '参考图顺序。2=第二张，3=第三张，第一张保存在任务中。无默认值，不能为空。';
COMMENT ON COLUMN app.image_reference.asset_id IS '本员工的参考素材编号。无默认值，不能为空。';
COMMENT ON COLUMN app.image_reference.sha256 IS '登记时核对的素材 SHA-256 小写十六进制摘要。无默认值，不能为空。';

CREATE TABLE app.image_quality (
    employee_id bigint NOT NULL,
    task_id uuid NOT NULL,
    status_code smallint NOT NULL DEFAULT 10,
    criteria text,
    summary text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_image_quality PRIMARY KEY (employee_id,task_id),
    CONSTRAINT fk_image_quality_task FOREIGN KEY (employee_id,task_id) REFERENCES app.image_task(employee_id,task_id),
    CONSTRAINT ck_image_quality_status_code CHECK (status_code IN (10,20,30,40,50)),
    CONSTRAINT ck_image_quality_criteria CHECK (criteria IS NULL OR
        (status_code IN (10,20) AND length(criteria)<=1000 AND btrim(criteria)<>'')),
    CONSTRAINT ck_image_quality_summary CHECK ((status_code IN (30,40))=(summary IS NOT NULL)
        AND length(summary)<=300 AND btrim(summary)<>''),
    CONSTRAINT ck_image_quality_time CHECK (updated_at>=created_at)
);
COMMENT ON TABLE app.image_quality IS '每名员工每个新任务至多一条异步成品质检，完成、失败或撤权时清除临时要求。';
COMMENT ON COLUMN app.image_quality.employee_id IS '所属员工编号，与任务归属一致。无默认值，不能为空。';
COMMENT ON COLUMN app.image_quality.task_id IS '本员工的生图任务编号。无默认值，不能为空。';
COMMENT ON COLUMN app.image_quality.status_code IS '质检状态。10=待检查，20=检查中，30=通过，40=需留意，50=未能检查。默认 10，不能为空。';
COMMENT ON COLUMN app.image_quality.criteria IS '临时质检要求摘要，最多 1000 字。默认 NULL 表示未提供或已清除。';
COMMENT ON COLUMN app.image_quality.summary IS '通过或需留意时的简短结论，最多 300 字。默认 NULL 表示未得出结论。';
COMMENT ON COLUMN app.image_quality.created_at IS '质检登记时间，含时区。默认当前时间，不能为空。';
COMMENT ON COLUMN app.image_quality.updated_at IS '最近质检状态变更时间，含时区。默认当前时间，不能为空。';
CREATE INDEX ix_image_quality_pending ON app.image_quality(employee_id,status_code,updated_at,task_id)
    WHERE status_code IN (10,20);
COMMENT ON INDEX app.ix_image_quality_pending IS '按员工及状态查找待检查任务和超时检查。';

ALTER TABLE app.image_reference ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.image_quality ENABLE ROW LEVEL SECURITY;
-- 原单核对模式也不能读取已停用员工的附加素材和质检内容。
CREATE POLICY reference_owner ON app.image_reference TO pilot_app
    USING (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10))
    WITH CHECK (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10));
CREATE POLICY quality_owner ON app.image_quality TO pilot_app
    USING (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10))
    WITH CHECK (employee_id=app.employee_id() AND EXISTS (
        SELECT 1 FROM app.employee_binding b WHERE b.employee_id=app.employee_id() AND b.status_code=10));
GRANT SELECT ON app.image_reference,app.image_quality TO pilot_app;
GRANT INSERT (employee_id,task_id,position_no,asset_id,sha256) ON app.image_reference TO pilot_app;
GRANT INSERT (employee_id,task_id,criteria), UPDATE (status_code,summary) ON app.image_quality TO pilot_app;

-- 只接受同一事务新建、尚未领取的本人任务，不能给历史任务补参考图或补发起质检。
CREATE FUNCTION app.guard_image_registration() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    t app.image_task%ROWTYPE;
BEGIN
    SELECT * INTO t FROM app.image_task
    WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id AND employee_id=app.employee_id()
        AND stage_code=10 AND frozen_at IS NULL AND version_no=1 AND xmin=pg_current_xact_id()::xid;
    IF NOT FOUND OR NOT app.binding_active(t.auth_version)
    THEN RAISE EXCEPTION '仅能随本人的新任务登记' USING ERRCODE='42501'; END IF;
    IF TG_TABLE_NAME='image_reference' THEN
        IF t.reference_asset_id IS NULL OR t.reference_asset_id=NEW.asset_id OR
           (NEW.position_no=3 AND NOT EXISTS (SELECT 1 FROM app.image_reference
                WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id AND position_no=2))
        THEN RAISE EXCEPTION '参考图重复或顺序不连续' USING ERRCODE='23514'; END IF;
        IF NOT EXISTS (SELECT 1 FROM app.asset WHERE employee_id=NEW.employee_id AND asset_id=NEW.asset_id
                       AND sha256=NEW.sha256)
        THEN RAISE EXCEPTION '参考素材或版本无效' USING ERRCODE='23503'; END IF;
    ELSIF t.execution_mode_code=20 AND t.request_scope_code IS DISTINCT FROM 20 THEN
        RAISE EXCEPTION '原验收批次不登记质检' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_image_registration() FROM PUBLIC;
CREATE TRIGGER image_reference_guard BEFORE INSERT ON app.image_reference
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_registration();
CREATE TRIGGER image_quality_registration BEFORE INSERT ON app.image_quality
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_registration();

CREATE FUNCTION app.guard_image_quality() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NOT ((OLD.status_code=10 AND NEW.status_code IN (20,50)) OR
            (OLD.status_code=20 AND NEW.status_code IN (30,40,50)))
    THEN RAISE EXCEPTION '质检不能跳步、重复领取或重开' USING ERRCODE='23514'; END IF;
    IF NEW.status_code<>50 AND NOT EXISTS (SELECT 1 FROM app.image_task
        WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id AND stage_code=50 AND result_code=10
        AND app.binding_active(auth_version))
    THEN RAISE EXCEPTION '质检须等待本人原单成功归档' USING ERRCODE='23514'; END IF;
    IF NEW.status_code IN (30,40,50) THEN NEW.criteria:=NULL; END IF;
    NEW.updated_at:=clock_timestamp();
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_image_quality() FROM PUBLIC;
CREATE TRIGGER image_quality_guard BEFORE UPDATE ON app.image_quality
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_quality();

-- 停用后应用角色已不能访问本人行，受限触发器只清理刚刚失败或撤权的在途质检。
CREATE FUNCTION app.cancel_image_quality() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_TABLE_NAME='employee_binding' THEN
        UPDATE app.image_quality SET status_code=50 WHERE employee_id=NEW.employee_id AND status_code IN (10,20);
    ELSE
        UPDATE app.image_quality SET status_code=50 WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id
            AND status_code IN (10,20);
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.cancel_image_quality() FROM PUBLIC;
CREATE TRIGGER employee_binding_cancel_quality AFTER UPDATE OF status_code ON app.employee_binding
    FOR EACH ROW WHEN (OLD.status_code IS DISTINCT FROM NEW.status_code AND NEW.status_code=20)
    EXECUTE FUNCTION app.cancel_image_quality();
CREATE TRIGGER image_task_cancel_quality AFTER UPDATE ON app.image_task
    FOR EACH ROW WHEN (NEW.result_code=20 OR NEW.frozen_at IS NOT NULL)
    EXECUTE FUNCTION app.cancel_image_quality();

INSERT INTO app.schema_migration(version_no) VALUES (11);
