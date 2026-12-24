-- 停用后的常规 RLS 只允许查看阶段 20/30/40。不能为更新失败终态而开放历史 50 数据。
CREATE FUNCTION app.fail_disabled_image(p_task uuid,p_execution uuid,p_reason integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject bigint:=app.employee_id();
BEGIN
    PERFORM 1 FROM app.employee_binding WHERE employee_id=subject AND status_code=20 FOR SHARE;
    IF NOT FOUND OR current_setting('app.reconcile',true) IS DISTINCT FROM '1'
    THEN RAISE EXCEPTION '停用任务核对身份无效' USING ERRCODE='42501'; END IF;

    -- 40301、50340 只允许在调用前终止。40030 仅用于已关联原单的明确拒绝。
    UPDATE app.image_task t SET stage_code=50,result_code=20,failure_code=p_reason
    FROM app.image_attempt a
    WHERE t.employee_id=subject AND t.task_id=p_task AND t.execution_id=p_execution
      AND t.lease_until>clock_timestamp() AND a.employee_id=subject AND a.task_id=t.task_id
      AND ((t.stage_code=20 AND p_reason IN (40301,50340) AND a.provider_task_id IS NULL
            AND EXISTS (SELECT 1 FROM app.audit_event s WHERE s.request_id=p_execution AND s.employee_id=subject
                        AND s.object_id=p_task::text AND s.audit_action_code=60 AND s.audit_outcome_code=10)
            AND NOT EXISTS (SELECT 1 FROM app.image_evidence e
                            WHERE e.employee_id=subject AND e.attempt_id=a.attempt_id))
           OR (t.stage_code IN (20,30) AND p_reason=40030 AND a.provider_task_id IS NOT NULL));
    IF NOT FOUND THEN RAISE EXCEPTION '停用任务不具备明确失败依据' USING ERRCODE='42501'; END IF;
    PERFORM app.audit(p_execution,70,30,p_task::text,p_reason);
END $$;
COMMENT ON FUNCTION app.fail_disabled_image IS '仅当前停用员工的有效原单核对事务可记明确失败。成功后关闭任务并追加审计，调用方无权查看历史终态。';
REVOKE ALL ON FUNCTION app.fail_disabled_image(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.fail_disabled_image(uuid,uuid,integer) TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (5);
