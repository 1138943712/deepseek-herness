-- 仅增加用途，不改历史任务、原单、额度或已用次数。新安装的额度版本仍为 1。
ALTER TABLE app.image_task
    ADD COLUMN request_scope_code smallint,
    ADD CONSTRAINT ck_image_task_request_scope_code CHECK (request_scope_code IN (20)),
    ADD CONSTRAINT ck_image_task_scope_mode CHECK (request_scope_code IS NULL OR execution_mode_code=20);
COMMENT ON COLUMN app.image_task.request_scope_code IS '生图申请用途。20=本人自助真实生图。默认 NULL 表示兼容原有模拟或验收任务。';
GRANT INSERT (request_scope_code) ON app.image_task TO pilot_app;
CREATE FUNCTION app.keep_image_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RAISE EXCEPTION '已登记的生图用途不可修改' USING ERRCODE='23514';
END $$;
REVOKE ALL ON FUNCTION app.keep_image_scope() FROM PUBLIC;
CREATE TRIGGER image_scope_guard BEFORE UPDATE OF request_scope_code ON app.image_task
    FOR EACH ROW WHEN (NEW.request_scope_code IS DISTINCT FROM OLD.request_scope_code)
    EXECUTE FUNCTION app.keep_image_scope();

-- 旧索引覆盖所有真实订单。先拒绝来源未知的历史批次，再只对原验收批次限制每人一次。
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.image_attempt WHERE batch_id<>'b74e82d1-358d-48ec-918e-923b7e246a70')
    THEN RAISE EXCEPTION '发现未识别的历史生图批次，请先核对'; END IF;
END $$;
DROP INDEX app.ux_image_attempt_slot;
CREATE UNIQUE INDEX ux_image_attempt_slot ON app.image_attempt(employee_id)
    WHERE batch_id='b74e82d1-358d-48ec-918e-923b7e246a70';
COMMENT ON INDEX app.ux_image_attempt_slot IS '原验收批次每名员工全期仅一次，失败超时仍占名额。';
COMMENT ON COLUMN app.image_attempt.batch_id IS '真实调用的用途批次 UUID，原验收与本人自助分开。默认 NULL 表示模拟。';

CREATE FUNCTION app.check_self_image_quota() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    q app.image_quota;
BEGIN
    SELECT iq.* INTO q FROM app.image_quota iq JOIN app.employee_binding b USING(employee_id)
        WHERE iq.employee_id=app.employee_id() AND b.status_code=10 AND iq.version_no>1;
    IF NOT FOUND THEN RETURN 50340; END IF;
    RETURN app.image_limit(q,(clock_timestamp() AT TIME ZONE q.business_zone)::date);
END $$;
COMMENT ON FUNCTION app.check_self_image_quota IS '本人自助生图只读预检。200 可排队，42940 达到上限，50340 未配置或不可核算。';

-- 私有旧入口只处理原验收和模拟。保持原名、参数和错误码，工作区不能指定批次。
ALTER FUNCTION app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb) RENAME TO reserve_image_v6;
REVOKE ALL ON FUNCTION app.reserve_image_v6(uuid,uuid,uuid,text,text,text,jsonb) FROM PUBLIC,pilot_app;
CREATE FUNCTION app.reserve_image(p_task uuid,p_execution uuid,p_attempt uuid,p_account text,
                                p_node text,p_digest text,p_memory jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    subject bigint := app.employee_id();
    binding_version integer;
    job app.image_task;
    q app.image_quota;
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
    IF job.request_scope_code IS NULL THEN
        RETURN app.reserve_image_v6(p_task,p_execution,p_attempt,p_account,p_node,p_digest,p_memory);
    END IF;
    IF job.request_scope_code<>20 OR job.execution_mode_code<>20 THEN RETURN 50340; END IF;
    -- 复核参考素材、适用记忆和额度。使用本人已锁定的任务，拒绝引用失效版本。
    IF job.reference_asset_id IS NOT NULL THEN
        PERFORM 1 FROM app.asset WHERE employee_id=subject AND asset_id=job.reference_asset_id
            AND sha256=job.reference_sha256 FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION '本人参考素材版本失效' USING ERRCODE='23503'; END IF;
    END IF;
    FOR item IN SELECT jsonb_array_elements(p_memory) LOOP
        PERFORM 1 FROM app.memory_version m WHERE m.employee_id=subject AND m.status_code=20
            AND m.kind_code IN (20,30) AND m.memory_id=(item->>'memoryId')::bigint
            AND m.version_no=(item->>'versionNo')::integer
            AND item=jsonb_build_object('memoryId',m.memory_id::text,'versionNo',m.version_no) FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION '采用的记忆版本失效' USING ERRCODE='23514'; END IF;
    END LOOP;
    SELECT * INTO q FROM app.image_quota WHERE employee_id=subject FOR UPDATE;
    IF NOT FOUND OR q.version_no<=1 THEN RETURN 50340; END IF;
    day_key:=(clock_timestamp() AT TIME ZONE q.business_zone)::date;
    decision:=app.image_limit(q,day_key);
    IF decision<>200 THEN RETURN decision; END IF;
    INSERT INTO app.image_attempt(employee_id,task_id,attempt_id,account_ref,node_ref,request_digest,
        memory_refs,batch_id,business_date,currency,quota_version,reserved_cost)
    VALUES (subject,p_task,p_attempt,p_account,p_node,p_digest,p_memory,'87c432dc-4b70-48e3-8c1b-39fdf8fe229d',
        day_key,q.currency,q.version_no,q.upper_cost);
    UPDATE app.image_task SET stage_code=20
    WHERE employee_id=subject AND task_id=p_task AND execution_id=p_execution AND lease_until>clock_timestamp()
        AND stage_code=10 AND frozen_at IS NULL AND request_scope_code=20;
    IF NOT FOUND THEN RAISE EXCEPTION '生图执行权已到期' USING ERRCODE='42501'; END IF;
    PERFORM app.audit(p_execution,60,10,p_task::text,NULL);
    PERFORM app.audit(p_execution,80,10,p_attempt::text,NULL);
    RETURN 200;
END $$;
COMMENT ON FUNCTION app.reserve_image IS '按已登记用途、本人授权与有效执行权核算。同一原消息最多一次提交，验收名额按旧规则限制。';
REVOKE ALL ON FUNCTION app.check_self_image_quota(),app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_self_image_quota(),app.reserve_image(uuid,uuid,uuid,text,text,text,jsonb) TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (7);
