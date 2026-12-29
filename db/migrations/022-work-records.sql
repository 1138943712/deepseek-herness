-- v21 的账本、去重键和批次锁不变。旧程序退出后仅在空闲窗口切换步骤约束。
LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '存在待核实请求或未交付任务，请先核对原单'; END IF;
END $$;
ALTER TABLE app.chat_usage DROP CONSTRAINT ck_chat_usage_team_step, DROP CONSTRAINT ck_chat_usage_quality_step;
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 6
        WHEN template_version=26 THEN step_no BETWEEN 1 AND 12
        WHEN template_version=27 THEN step_no=2
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 只用步骤 2 至 6，26 起草可用步骤 1 至 12，27 只用步骤 2。历史终态保留。';
ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_quality_step
    CHECK (template_version NOT IN (30,34) OR step_no BETWEEN 1 AND 12);
COMMENT ON CONSTRAINT ck_chat_usage_quality_step ON app.chat_usage IS
    '30 终审与 34 动态规划仍按串行请求登记，可用步骤 1 至 12。';
COMMENT ON COLUMN app.chat_usage.template_version IS
    '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策，30=最终答案校验，31=批量生图意图，32=批量生图决策，33=以图生图决策，34=动态规划。';
-- 只扩展整轮候选和首次调用窗口两处模板条件，保留 v20 的费用、原因、匿名分组和原授权。
DO $$ DECLARE body text; old_filter text:='template_version BETWEEN 26 AND 30';
BEGIN
    SELECT prosrc INTO STRICT body FROM pg_proc
        WHERE oid='app.agent_delivery_summary()'::regprocedure AND proowner=current_user::regrole;
    IF regexp_count(body,old_filter)<>2 THEN RAISE EXCEPTION 'v20 交付统计模板口径不匹配'; END IF;
    EXECUTE format('CREATE OR REPLACE FUNCTION app.agent_delivery_summary() RETURNS jsonb
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS %L',
        replace(body,old_filter,'(template_version BETWEEN 26 AND 30 OR template_version=34)'));
END $$;

CREATE TABLE app.agent_branch (
    employee_id bigint NOT NULL,
    event_key text NOT NULL,
    step_no smallint NOT NULL,
    auth_version integer NOT NULL,
    input_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    ciphertext bytea NOT NULL,
    CONSTRAINT pk_agent_branch PRIMARY KEY(employee_id,event_key,step_no),
    CONSTRAINT fk_agent_branch_run FOREIGN KEY(employee_id,event_key) REFERENCES app.agent_run(employee_id,event_key),
    CONSTRAINT fk_agent_branch_usage FOREIGN KEY(employee_id,event_key,step_no) REFERENCES app.chat_usage(employee_id,event_key,step_no),
    CONSTRAINT ck_agent_branch_hash CHECK(input_hash ~ '^[a-f0-9]{64}$' AND auth_version>0),
    CONSTRAINT ck_agent_branch_data CHECK(octet_length(ciphertext) BETWEEN 29 AND 262144)
);
COMMENT ON TABLE app.agent_branch IS '每个已核实成功的并行分支一份临时断点，终止或进入待交付时销毁。';
COMMENT ON COLUMN app.agent_branch.employee_id IS '受信工作区所属员工编号。';
COMMENT ON COLUMN app.agent_branch.event_key IS '本人原始消息摘要，关联主断点和计量登记。';
COMMENT ON COLUMN app.agent_branch.step_no IS '原批次内的模型步骤号，1 至 12，和原用量登记一一对应。';
COMMENT ON COLUMN app.agent_branch.auth_version IS '任务开始时的有效授权版本，正整数。';
COMMENT ON COLUMN app.agent_branch.input_hash IS '由调度器计算的分支输入摘要，64 位小写十六进制。';
COMMENT ON COLUMN app.agent_branch.expires_at IS '写入时主断点的恢复期限，含时区，不随接管延长。';
COMMENT ON COLUMN app.agent_branch.ciphertext IS '绑定员工、原消息、记忆、步骤和输入摘要的分支密文，最多 262144 字节。';
ALTER TABLE app.agent_branch ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_owner ON app.agent_branch TO pilot_app
    USING (employee_id=app.employee_id() AND app.binding_active(auth_version) AND expires_at>clock_timestamp())
    WITH CHECK (employee_id=app.employee_id() AND app.binding_active(auth_version) AND expires_at>clock_timestamp()
        AND EXISTS (SELECT FROM app.agent_run r JOIN app.chat_usage u USING(employee_id,event_key)
          WHERE r.employee_id=agent_branch.employee_id AND r.event_key=agent_branch.event_key
            AND r.stage_code=20 AND r.auth_version=agent_branch.auth_version AND r.recover_until=agent_branch.expires_at
            AND r.lease_until>clock_timestamp() AND u.status_code=20 AND u.step_no=agent_branch.step_no));
GRANT SELECT,INSERT ON app.agent_branch TO pilot_app;

CREATE TABLE app.agent_work (
    employee_id bigint NOT NULL,
    id uuid NOT NULL,
    event_key text NOT NULL,
    auth_version integer NOT NULL,
    root_id uuid NOT NULL,
    parent_id uuid,
    version_no integer NOT NULL,
    ciphertext bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_agent_work PRIMARY KEY(employee_id,id),
    CONSTRAINT uq_agent_work_event UNIQUE(employee_id,event_key),
    CONSTRAINT uq_agent_work_version UNIQUE(employee_id,root_id,version_no),
    CONSTRAINT fk_agent_work_run FOREIGN KEY(employee_id,event_key) REFERENCES app.agent_run(employee_id,event_key),
    CONSTRAINT fk_agent_work_root FOREIGN KEY(employee_id,root_id) REFERENCES app.agent_work(employee_id,id) ON DELETE CASCADE,
    CONSTRAINT fk_agent_work_parent FOREIGN KEY(employee_id,parent_id) REFERENCES app.agent_work(employee_id,id) ON DELETE CASCADE,
    CONSTRAINT ck_agent_work_version CHECK(auth_version>0 AND (
        (version_no=1 AND root_id=id AND parent_id IS NULL) OR
        (version_no>1 AND root_id<>id AND parent_id IS NOT NULL AND parent_id<>id))),
    CONSTRAINT ck_agent_work_data CHECK(octet_length(ciphertext) BETWEEN 29 AND 1048576)
);
COMMENT ON TABLE app.agent_work IS '本人文字方案的单个不可变版本。待交付时写入，仅成功交付后可读，删除项目同时清理全部版本及经验。';
COMMENT ON COLUMN app.agent_work.employee_id IS '受信工作区所属员工编号。';
COMMENT ON COLUMN app.agent_work.id IS '此版本的随机唯一编号，查询仍须核验员工与授权。';
COMMENT ON COLUMN app.agent_work.event_key IS '本人原始消息摘要，同一事件最多保存一次。';
COMMENT ON COLUMN app.agent_work.auth_version IS '原消息的员工授权版本，重新授权后旧版本不可访问。';
COMMENT ON COLUMN app.agent_work.root_id IS '同一项目第一版的编号，禁止跨员工、会话或项目接续。';
COMMENT ON COLUMN app.agent_work.parent_id IS '本次依据的同项目版本编号，默认 NULL 表示初版。';
COMMENT ON COLUMN app.agent_work.version_no IS '项目内从 1 递增的版本号，可从历史版本继续编写。';
COMMENT ON COLUMN app.agent_work.ciphertext IS '绑定员工、消息和版本链的原问题、任务需求与成稿密文，最多 1048576 字节。';
COMMENT ON COLUMN app.agent_work.created_at IS '版本保存时间，含时区，默认当前时间。';
CREATE INDEX idx_agent_work_recent ON app.agent_work(employee_id,created_at DESC,id DESC);
COMMENT ON INDEX app.idx_agent_work_recent IS '本人版本清单按保存时间与随机编号稳定翻页。';
ALTER TABLE app.agent_work ENABLE ROW LEVEL SECURITY;
CREATE POLICY work_owner ON app.agent_work TO pilot_app
    USING (employee_id=app.employee_id() AND app.binding_active(auth_version)
      AND EXISTS (SELECT FROM app.agent_run r WHERE r.employee_id=agent_work.employee_id
        AND r.event_key=agent_work.event_key AND r.auth_version=agent_work.auth_version AND r.stage_code=40))
    WITH CHECK (employee_id=app.employee_id() AND app.binding_active(auth_version)
      AND EXISTS (SELECT FROM app.agent_run r WHERE r.employee_id=agent_work.employee_id
        AND r.event_key=agent_work.event_key AND r.auth_version=agent_work.auth_version
        AND r.stage_code=30 AND r.recover_until>clock_timestamp()));
CREATE POLICY work_delete_root ON app.agent_work AS RESTRICTIVE FOR DELETE TO pilot_app USING(id=root_id);
GRANT SELECT,INSERT,DELETE ON app.agent_work TO pilot_app;
-- v14 已授权 pilot_app 登记 agent_run，新增列只可随原消息写入，不授予后续修改权。
ALTER TABLE app.agent_run ADD COLUMN parent_work_id uuid,
    ADD CONSTRAINT fk_agent_run_parent_work FOREIGN KEY(employee_id,parent_work_id)
        REFERENCES app.agent_work(employee_id,id) ON DELETE SET NULL (parent_work_id);
COMMENT ON COLUMN app.agent_run.parent_work_id IS '登记时选定的同员工项目版本。默认 NULL 表示新任务或原版已删除，禁止自动改指另一版本。';
CREATE INDEX idx_agent_run_parent_work ON app.agent_run(employee_id,parent_work_id) WHERE parent_work_id IS NOT NULL;
COMMENT ON INDEX app.idx_agent_run_parent_work IS '删除项目时只核对引用该版本的本人任务。';
CREATE FUNCTION app.guard_work_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM app.agent_run t WHERE t.employee_id=NEW.employee_id AND t.event_key=NEW.event_key
        AND t.parent_work_id IS NOT DISTINCT FROM NEW.parent_id)
        OR NEW.parent_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM app.agent_work p JOIN app.memory_event e USING(employee_id,event_key)
        JOIN app.memory_event n ON n.employee_id=p.employee_id AND n.session_key=e.session_key AND n.event_key=NEW.event_key
        JOIN app.agent_run r ON r.employee_id=p.employee_id AND r.event_key=p.event_key
        JOIN app.agent_run t ON t.employee_id=p.employee_id AND t.event_key=NEW.event_key
        WHERE p.employee_id=NEW.employee_id AND p.id=NEW.parent_id AND p.root_id=NEW.root_id
          AND p.auth_version=NEW.auth_version AND r.memory_revision=t.memory_revision AND r.stage_code=40
          AND r.changed_at>clock_timestamp()-interval '24 hours'
          AND NEW.version_no=(SELECT max(w.version_no)+1 FROM app.agent_work w
              WHERE w.employee_id=p.employee_id AND w.root_id=p.root_id))
    THEN RAISE EXCEPTION '方案来源已失效' USING ERRCODE='23514'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_work_parent() FROM PUBLIC;
CREATE TRIGGER work_parent_guard BEFORE INSERT ON app.agent_work
    FOR EACH ROW EXECUTE FUNCTION app.guard_work_parent();

CREATE TABLE app.agent_lesson (
    employee_id bigint NOT NULL,
    id uuid NOT NULL,
    work_id uuid NOT NULL,
    auth_version integer NOT NULL,
    version_no integer NOT NULL DEFAULT 1,
    status_code smallint NOT NULL DEFAULT 10,
    style_code smallint NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_agent_lesson PRIMARY KEY(employee_id,id),
    CONSTRAINT uq_agent_lesson_style UNIQUE(employee_id,work_id,style_code),
    CONSTRAINT fk_agent_lesson_work FOREIGN KEY(employee_id,work_id) REFERENCES app.agent_work(employee_id,id) ON DELETE CASCADE,
    CONSTRAINT ck_agent_lesson_version CHECK(auth_version>0 AND version_no>0),
    CONSTRAINT ck_agent_lesson_status CHECK(status_code IN (10,20,30)),
    CONSTRAINT ck_agent_lesson_style CHECK(style_code IN (10,20,30,40,50,60))
);
COMMENT ON TABLE app.agent_lesson IS '本人对已交付版本主动选择的写作经验。只存白名单样式码，不持有指令、模型答复或原话摘录。';
COMMENT ON COLUMN app.agent_lesson.employee_id IS '提交反馈的受信员工编号。';
COMMENT ON COLUMN app.agent_lesson.id IS '经验编号，修改、停用、删除均按本人和此编号定位。';
COMMENT ON COLUMN app.agent_lesson.work_id IS '本人选择的已交付来源版本，随项目删除。';
COMMENT ON COLUMN app.agent_lesson.auth_version IS '员工选择建议时的有效授权版本。';
COMMENT ON COLUMN app.agent_lesson.version_no IS '每次本人操作严格加一的并发版本号，默认 1。';
COMMENT ON COLUMN app.agent_lesson.status_code IS '任务经验状态。10=待确认，20=生效，30=停用。默认 10，不能为空。';
COMMENT ON COLUMN app.agent_lesson.style_code IS '本人选择的写作建议。10=先给结论，再说明理由，20=使用短句，减少重复，30=分段并添加小标题，40=按步骤列出清单，50=单列风险和应对建议，60=用简短示例说明要点。无默认值，不能为空。';
COMMENT ON COLUMN app.agent_lesson.changed_at IS '上次主动操作时间，含时区，默认当前时间。待确认超过 30 天清除。';
ALTER TABLE app.agent_lesson ENABLE ROW LEVEL SECURITY;
CREATE POLICY lesson_owner ON app.agent_lesson TO pilot_app
    USING (employee_id=app.employee_id() AND app.binding_active(auth_version)
        AND (status_code<>10 OR changed_at>clock_timestamp()-interval '720 hours')
        AND EXISTS (SELECT FROM app.agent_work w WHERE w.employee_id=agent_lesson.employee_id
          AND w.id=agent_lesson.work_id AND w.auth_version=agent_lesson.auth_version))
    WITH CHECK (employee_id=app.employee_id() AND app.binding_active(auth_version)
        AND EXISTS (SELECT FROM app.agent_work w WHERE w.employee_id=agent_lesson.employee_id
          AND w.id=agent_lesson.work_id AND w.auth_version=agent_lesson.auth_version));
GRANT SELECT,DELETE ON app.agent_lesson TO pilot_app;
GRANT INSERT(employee_id,id,work_id,auth_version,style_code), UPDATE(status_code,style_code,version_no) ON app.agent_lesson TO pilot_app;
CREATE FUNCTION app.guard_lesson_edit() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NEW.version_no<>OLD.version_no+1 OR (NEW.style_code<>OLD.style_code AND NEW.status_code<>10)
    THEN RAISE EXCEPTION '修改经验须增加版本并重新确认' USING ERRCODE='23514'; END IF;
    NEW.changed_at:=clock_timestamp();
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_lesson_edit() FROM PUBLIC;
CREATE TRIGGER lesson_edit_guard BEFORE UPDATE ON app.agent_lesson
    FOR EACH ROW EXECUTE FUNCTION app.guard_lesson_edit();
-- 保留在途模型的结算权。已发送的 20 由回执处理器复核经验版本，或由租约回收处理未知结果。
CREATE FUNCTION app.expire_lesson_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    UPDATE app.agent_run SET stage_code=80,checkpoint=NULL,execution_id=NULL,lease_until=NULL,
        changed_at=clock_timestamp(),task_sources=NULL
      WHERE employee_id=OLD.employee_id AND stage_code IN (10,30);
    UPDATE app.agent_run SET task_sources=NULL WHERE employee_id=OLD.employee_id AND task_sources IS NOT NULL;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.expire_lesson_runs() FROM PUBLIC;
CREATE TRIGGER lesson_removed AFTER DELETE ON app.agent_lesson
    FOR EACH ROW WHEN (OLD.status_code=20) EXECUTE FUNCTION app.expire_lesson_runs();
CREATE TRIGGER lesson_changed AFTER UPDATE ON app.agent_lesson
    FOR EACH ROW WHEN (OLD.status_code=20 OR NEW.status_code=20) EXECUTE FUNCTION app.expire_lesson_runs();

-- 外键清空时仍有 OLD 的引用，触发器只阻断该版本的待执行和待交付任务。
-- 20 在途的原调用要先结算账本，执行者复查来源后停止，崩溃则保留原单待核对。
CREATE FUNCTION app.clear_work_references() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF OLD.stage_code IN (10,30) THEN
        NEW.stage_code:=80;
        NEW.checkpoint:=NULL;
        NEW.execution_id:=NULL;
        NEW.lease_until:=NULL;
        NEW.task_sources:=NULL;
        NEW.changed_at:=clock_timestamp();
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.clear_work_references() FROM PUBLIC;
CREATE TRIGGER work_removed BEFORE UPDATE OF parent_work_id ON app.agent_run
    FOR EACH ROW WHEN (OLD.parent_work_id IS NOT NULL AND NEW.parent_work_id IS NULL)
    EXECUTE FUNCTION app.clear_work_references();

CREATE FUNCTION app.clear_run_data() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    DELETE FROM app.agent_branch WHERE employee_id=NEW.employee_id AND event_key=NEW.event_key;
    IF NEW.stage_code NOT IN (30,40) AND OLD.parent_work_id IS NOT DISTINCT FROM NEW.parent_work_id THEN
        DELETE FROM app.agent_work WHERE employee_id=NEW.employee_id AND event_key=NEW.event_key;
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.clear_run_data() FROM PUBLIC;
CREATE TRIGGER run_data_clear AFTER UPDATE OF stage_code,parent_work_id ON app.agent_run
    FOR EACH ROW WHEN (NEW.stage_code NOT IN (10,20)) EXECUTE FUNCTION app.clear_run_data();

-- 复用现有定期清理作业；未确认的经验到期后 RLS 先停止访问，后台再物理删除。
CREATE OR REPLACE FUNCTION app.prune_memory() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE binding record; total integer:=0; expired integer;
BEGIN
    FOR binding IN SELECT employee_id,auth_version,disabled_at FROM app.employee_binding ORDER BY employee_id FOR SHARE LOOP
        total:=total+app.prune_employee_memory(binding.employee_id,binding.disabled_at);
        DELETE FROM app.agent_lesson WHERE employee_id=binding.employee_id AND
            ((status_code=10 AND changed_at<=clock_timestamp()-interval '720 hours')
              OR (auth_version<>binding.auth_version AND
                 (binding.disabled_at IS NULL OR binding.disabled_at<=clock_timestamp()-interval '168 hours')));
        GET DIAGNOSTICS expired=ROW_COUNT;
        total:=total+expired;
        IF expired>0 THEN
            INSERT INTO app.audit_event(request_id,employee_id,executor,audit_action_code,audit_outcome_code,object_id,auth_version)
            VALUES(gen_random_uuid(),binding.employee_id,coalesce(nullif(current_setting('role'),'none'),session_user::text),
                40,10,binding.employee_id::text,binding.auth_version);
        END IF;
    END LOOP;
    RETURN total;
END $$;
COMMENT ON FUNCTION app.prune_memory IS '逐员工清理到期的记忆、依据和任务经验，待确认经验 30 天过期，停权满 7 天或已更换授权时清除旧经验。';

-- 原始诊断表仍不可读，按本人员工的单个已登记任务返回安全的步骤字段。
CREATE FUNCTION app.work_steps(p_event text) RETURNS TABLE (
    step_no smallint,kind_code smallint,tool_code smallint,elapsed_ms integer,
    delivery_reason_code smallint,occurred_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT e.step_no,e.kind_code,e.tool_code,e.elapsed_ms,e.delivery_reason_code,e.occurred_at
    FROM app.agent_step_event e JOIN app.agent_run r USING(employee_id,event_key)
    WHERE e.employee_id=app.employee_id() AND e.event_key=p_event AND app.binding_active(r.auth_version)
    ORDER BY e.occurred_at,e.event_id
$$;
COMMENT ON FUNCTION app.work_steps IS '按当前员工和授权读取单个本人任务的固定步骤码及耗时，禁止管理员或匿名跨用户查询。';
REVOKE ALL ON FUNCTION app.work_steps(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_steps(text) TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES (22);
