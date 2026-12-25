-- 无回执时可以完成账单核对，原始结果和费用仍保留未知。迟到证据可重新唤醒原任务。
ALTER TABLE app.image_task ADD COLUMN reviewed_at timestamptz,
    ADD CONSTRAINT ck_image_task_reviewed_at CHECK (reviewed_at IS NULL OR (
        execution_mode_code=20 AND stage_code=30 AND result_code=30 AND next_at IS NULL
        AND execution_id IS NULL AND reviewed_at>=created_at) IS TRUE);
COMMENT ON COLUMN app.image_task.reviewed_at IS '人工查验服务商日志未找到对应原单的时间。默认 NULL 表示没有本次核对记录。仅适用于无回执的暂停任务，迟到证据恢复核对时清空，保留审计。';
CREATE FUNCTION app.reopen_image_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    NEW.reviewed_at:=NULL;
    RETURN NEW;
END $$;
CREATE TRIGGER image_review_reopen BEFORE UPDATE OF execution_id ON app.image_task
    FOR EACH ROW WHEN (OLD.reviewed_at IS NOT NULL AND NEW.execution_id IS NOT NULL)
    EXECUTE FUNCTION app.reopen_image_review();

-- 运维在核对账单、账号及时间后执行。只接受本人原始尝试，拒绝已知原单、费用和在途任务。
CREATE FUNCTION app.review_image_receipt(p_task uuid,p_attempt uuid,p_account text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    subject bigint:=app.employee_id();
BEGIN
    PERFORM 1 FROM app.image_attempt a
    WHERE a.employee_id=subject AND a.task_id=p_task AND a.attempt_id=p_attempt
        AND a.account_ref=p_account AND a.provider_task_id IS NULL
        AND a.usage_data IS NULL AND a.cost IS NULL FOR UPDATE;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM app.image_evidence WHERE employee_id=subject AND attempt_id=p_attempt)
    THEN RAISE EXCEPTION '原尝试不匹配或已有回执或用量' USING ERRCODE='23514'; END IF;
    UPDATE app.image_task SET reviewed_at=clock_timestamp()
    WHERE employee_id=subject AND task_id=p_task AND stage_code=30 AND result_code=30
        AND execution_mode_code=20 AND request_scope_code=20 AND execution_id IS NULL
        AND next_at IS NULL AND reviewed_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION '该任务不符合无原单核对条件' USING ERRCODE='23514'; END IF;
    PERFORM app.audit(gen_random_uuid(),90,10,p_task::text,40401);
END $$;
COMMENT ON FUNCTION app.review_image_receipt IS '仅运维使用。审计动作 90、结果 10、原因 40401 表示已查服务商日志且未匹配原单。保留原尝试和未知用量。';
REVOKE ALL ON FUNCTION app.reopen_image_review(),app.review_image_receipt(uuid,uuid,text) FROM PUBLIC;
INSERT INTO app.schema_migration(version_no) VALUES (9);
