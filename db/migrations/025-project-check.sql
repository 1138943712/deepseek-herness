DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM pg_proc WHERE oid='app.guard_work_parent()'::regprocedure
      AND proowner='pilot_owner'::regrole AND NOT prosecdef
      AND proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND obj_description(oid,'pg_proc') IS NOT NULL
      AND prosrc LIKE '%n.session_key=e.session_key%interval ''24 hours''%current_setting(''app.selected_work'',true)=NEW.event_key||''/''||NEW.parent_id::text%'
      AND prosrc LIKE '%p.auth_version=NEW.auth_version AND r.memory_revision=t.memory_revision AND r.stage_code=40%'
      AND NOT has_function_privilege('pilot_app',oid,'EXECUTE'))
    THEN RAISE EXCEPTION '项目来源、员工授权或显式选择保护不匹配'; END IF;
END $$;
