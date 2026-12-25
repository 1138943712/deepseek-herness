-- 两种构造模板沿用现有尝试表。旧调用固定使用版本 1，历史用量和任务均不回填。
ALTER TABLE app.image_attempt ADD CONSTRAINT ck_image_attempt_template_version CHECK (template_version IN (1,2));
COMMENT ON COLUMN app.image_attempt.template_version IS '本次请求的构造模板版本。1=商品摄影与参考图，2=通用文生图。默认 1，不能为空。';

-- 复用原有授权、额度、去重和记忆检查。版本登记必须与提交尝试一起提交或回滚。
CREATE FUNCTION app.reserve_image(p_task uuid,p_execution uuid,p_attempt uuid,p_account text,
                                  p_node text,p_digest text,p_memory jsonb,p_template_version integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    decision integer;
BEGIN
    IF p_template_version IS NULL OR p_template_version NOT IN (1,2)
    THEN RAISE EXCEPTION '未知生图模板版本' USING ERRCODE='23514'; END IF;
    decision:=app.reserve_image(p_task,p_execution,p_attempt,p_account,p_node,p_digest,p_memory);
    IF decision=200 AND p_template_version=2 THEN
        UPDATE app.image_attempt a SET template_version=2
        FROM app.image_task t
        WHERE a.employee_id=app.employee_id() AND a.task_id=p_task AND a.attempt_id=p_attempt
          AND a.template_version=1 AND t.employee_id=a.employee_id AND t.task_id=a.task_id
          AND t.execution_id=p_execution AND t.stage_code=20 AND t.input_type_code=10
          AND (t.execution_mode_code=10 OR t.request_scope_code=20);
        IF NOT FOUND THEN RAISE EXCEPTION '通用文生图模板仅用于模拟或本人自助文生图' USING ERRCODE='23514'; END IF;
    END IF;
    RETURN decision;
END $$;
COMMENT ON FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer) IS '在原生图授权事务中记录实际使用的模板版本。通用文生图不得占用验收名额或代替参考图。';
REVOKE ALL ON FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb,integer) TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (8);
