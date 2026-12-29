\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(746218,1);
DO $$ BEGIN
    IF current_database()<>'pilot' OR current_setting('server_version_num')::int/10000<>18
       OR (SELECT count(*) FROM app.schema_migration WHERE version_no BETWEEN 1 AND 24)<>24
       OR EXISTS(SELECT FROM app.schema_migration WHERE version_no NOT BETWEEN 1 AND 25)
    THEN RAISE EXCEPTION '仅支持 PostgreSQL 18 v25 到 v24'; END IF;
END $$;
SELECT EXISTS(SELECT FROM app.schema_migration WHERE version_no=25) AS installed_project \gset
\if :installed_project
SET LOCAL ROLE pilot_owner;
LOCK TABLE app.agent_run,app.chat_usage,app.agent_work IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '需排空在途请求'; END IF;
END $$;
DO $$ BEGIN
    IF EXISTS (SELECT FROM app.agent_work w JOIN app.agent_work p ON p.employee_id=w.employee_id AND p.id=w.parent_id
       JOIN app.memory_event e ON e.employee_id=p.employee_id AND e.event_key=p.event_key
       JOIN app.memory_event n ON n.employee_id=w.employee_id AND n.event_key=w.event_key
       WHERE e.session_key<>n.session_key)
    THEN RAISE EXCEPTION '已有跨会话版本，保留历史并向前修复'; END IF;
END $$;
CREATE OR REPLACE FUNCTION app.guard_work_parent() RETURNS trigger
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
COMMENT ON FUNCTION app.guard_work_parent IS NULL;
DELETE FROM app.schema_migration WHERE version_no=25;
\endif
COMMIT;
