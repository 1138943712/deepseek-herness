-- 原任务全部继续使用旧执行链。新本地单只能从本人自助请求登记，不能转为外发。
ALTER TABLE app.image_task
    ADD COLUMN engine_code smallint NOT NULL DEFAULT 10,
    ADD CONSTRAINT ck_image_task_engine_code CHECK (engine_code IN (10,20)),
    ADD CONSTRAINT ck_image_task_local CHECK (engine_code<>20 OR (
        execution_mode_code=20 AND request_scope_code IS NOT DISTINCT FROM 20
        AND input_type_code=20 AND stage_code IN (10,50)
        AND poll_count=0 AND archive_count=0 AND archive_recovery_count=0));
COMMENT ON COLUMN app.image_task.engine_code IS '图片执行方式。10=服务商适配器或原模拟，20=本地纯色换背景。默认 10，不能为空。';
COMMENT ON CONSTRAINT ck_image_task_local ON app.image_task IS '本地只处理已登记的本人自助参考图，不经过外部提交、查单、下载恢复阶段。';
GRANT INSERT (engine_code) ON app.image_task TO pilot_app;

CREATE FUNCTION app.guard_image_engine() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_TABLE_NAME='image_task' THEN
        RAISE EXCEPTION '登记后不能切换执行方式' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM app.image_task
               WHERE employee_id=NEW.employee_id AND task_id=NEW.task_id AND engine_code=20)
    THEN RAISE EXCEPTION '本地任务禁止外部提交和附加参考图' USING ERRCODE='23514'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_image_engine() FROM PUBLIC;
CREATE TRIGGER image_engine_guard BEFORE UPDATE OF engine_code ON app.image_task
    FOR EACH ROW WHEN (NEW.engine_code IS DISTINCT FROM OLD.engine_code) EXECUTE FUNCTION app.guard_image_engine();
CREATE TRIGGER image_attempt_engine_guard BEFORE INSERT ON app.image_attempt
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_engine();
CREATE TRIGGER image_reference_engine_guard BEFORE INSERT ON app.image_reference
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_engine();

-- 本地完成和普通回执分开核验。登记、领取、续租、冻结仍经过原有保护。
CREATE FUNCTION app.finish_local_image() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF OLD.stage_code<>10 OR OLD.frozen_at IS NOT NULL OR OLD.execution_id IS NULL
       OR OLD.lease_until<=clock_timestamp() OR OLD.execution_id IS DISTINCT FROM NEW.execution_id
       OR OLD.lease_until IS DISTINCT FROM NEW.lease_until
    THEN RAISE EXCEPTION '本地处理须持有原任务有效租约' USING ERRCODE='23514'; END IF;
    IF OLD.employee_id IS DISTINCT FROM app.employee_id() OR NOT app.binding_active(OLD.auth_version)
    THEN RAISE EXCEPTION '本地处理授权已失效' USING ERRCODE='42501'; END IF;
    IF EXISTS (SELECT 1 FROM app.image_attempt WHERE employee_id=OLD.employee_id AND task_id=OLD.task_id)
       OR EXISTS (SELECT 1 FROM app.image_reference WHERE employee_id=OLD.employee_id AND task_id=OLD.task_id)
    THEN RAISE EXCEPTION '本地任务存在外部提交或附加参考图' USING ERRCODE='23514'; END IF;
    IF NEW.result_code=10 AND (NEW.progress<>100 OR NOT EXISTS (
        SELECT 1 FROM app.asset src JOIN app.asset dst USING (employee_id)
        WHERE src.employee_id=OLD.employee_id AND src.asset_id=OLD.reference_asset_id
          AND src.sha256=OLD.reference_sha256 AND dst.asset_id=NEW.output_asset_id
          AND dst.xmin=pg_current_xact_id()::xid AND dst.width=src.width AND dst.height=src.height))
    THEN RAISE EXCEPTION '本地成品须在本次事务按原尺寸归档' USING ERRCODE='23514'; END IF;
    NEW.request_text:=NULL;
    NEW.execution_id:=NULL;
    NEW.lease_until:=NULL;
    NEW.next_at:=NULL;
    NEW.version_no:=OLD.version_no+1;
    NEW.updated_at:=clock_timestamp();
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.finish_local_image() FROM PUBLIC;
DROP TRIGGER image_task_guard ON app.image_task;
CREATE TRIGGER image_task_guard BEFORE INSERT ON app.image_task
    FOR EACH ROW EXECUTE FUNCTION app.guard_image_task();
CREATE TRIGGER image_progress_guard BEFORE UPDATE ON app.image_task
    FOR EACH ROW WHEN (OLD.engine_code<>20 OR NEW.stage_code<>50) EXECUTE FUNCTION app.guard_image_task();
CREATE TRIGGER image_local_guard BEFORE UPDATE ON app.image_task
    FOR EACH ROW WHEN (OLD.engine_code=20 AND NEW.stage_code=50) EXECUTE FUNCTION app.finish_local_image();
INSERT INTO app.schema_migration(version_no) VALUES (12);
