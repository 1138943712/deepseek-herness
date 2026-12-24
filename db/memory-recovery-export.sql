-- 停写后从可信源库以 psql -X -qAt -f 导出一行 JSON。独立保管其 SHA-256（含末尾 LF）。
-- 仅列出防重与撤回所需的标识和状态。不得包含规则、摘录、整理候选、图片或凭据。
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';
SET LOCAL statement_timeout = '30s';
DO $$
BEGIN
    IF current_database() <> 'pilot' OR current_user <> 'postgres'
       OR (SELECT count(*) FROM app.employee_binding) <> 2 THEN
        RAISE EXCEPTION '仅支持双账号试点库的运维导出';
    END IF;
END $$;
SELECT jsonb_build_object(
    'format', 1,
    'migrations', (SELECT jsonb_agg(to_jsonb(m) ORDER BY version_no) FROM app.schema_migration m),
    'bindings', (SELECT jsonb_agg(to_jsonb(b) ORDER BY employee_id) FROM (
        SELECT employee_id, slot_code, auth_version, status_code, disabled_at FROM app.employee_binding
    ) b),
    'events', COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY employee_id,event_key) FROM (
        SELECT employee_id, event_key, session_key, created_at FROM app.memory_event
    ) e), '[]'::jsonb),
    'withdrawals', COALESCE((SELECT jsonb_agg(to_jsonb(w) ORDER BY employee_id,event_key,memory_id) FROM (
        SELECT employee_id, event_key, memory_id, version_no, withdrawn_at FROM app.memory_withdrawal
    ) w), '[]'::jsonb),
    'versions', COALESCE((SELECT jsonb_agg(to_jsonb(v) ORDER BY employee_id,memory_id,version_no) FROM (
        SELECT employee_id, memory_id, version_no, status_code FROM app.memory_version
    ) v), '[]'::jsonb)
);
COMMIT;
