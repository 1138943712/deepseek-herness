-- 仅允许原文明确选中的同员工、同授权和同记忆版本跨会话续写。
LOCK TABLE app.agent_run,app.chat_usage,app.agent_work IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '需排空在途请求'; END IF;
END $$;
CREATE OR REPLACE FUNCTION app.guard_work_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM app.agent_run t WHERE t.employee_id=NEW.employee_id AND t.event_key=NEW.event_key
        AND t.parent_work_id IS NOT DISTINCT FROM NEW.parent_id)
        OR NEW.parent_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM app.agent_work p JOIN app.memory_event e USING(employee_id,event_key)
        JOIN app.memory_event n ON n.employee_id=p.employee_id AND n.event_key=NEW.event_key
        JOIN app.agent_run r ON r.employee_id=p.employee_id AND r.event_key=p.event_key
        JOIN app.agent_run t ON t.employee_id=p.employee_id AND t.event_key=NEW.event_key
        WHERE p.employee_id=NEW.employee_id AND p.id=NEW.parent_id AND p.root_id=NEW.root_id
          AND p.auth_version=NEW.auth_version AND r.memory_revision=t.memory_revision AND r.stage_code=40
          AND ((n.session_key=e.session_key AND r.changed_at>clock_timestamp()-interval '24 hours')
               OR current_setting('app.selected_work',true)=NEW.event_key||'/'||NEW.parent_id::text)
          AND NEW.version_no=(SELECT max(w.version_no)+1 FROM app.agent_work w
              WHERE w.employee_id=p.employee_id AND w.root_id=p.root_id))
    THEN RAISE EXCEPTION '方案来源已失效' USING ERRCODE='23514'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_work_parent() FROM PUBLIC;
COMMENT ON FUNCTION app.guard_work_parent IS '续作需本人已交付版本；跨会话或超过 24 小时必须显式指名本条消息的来源。';
INSERT INTO app.schema_migration(version_no) VALUES(25);
