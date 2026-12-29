DO $$ DECLARE target oid:='app.agent_limits'::regclass;
BEGIN
    IF NOT EXISTS(SELECT FROM pg_class WHERE oid=target AND relowner='pilot_owner'::regrole AND relrowsecurity
      AND obj_description(oid,'pg_class') IS NOT NULL)
      OR EXISTS(SELECT FROM pg_policy WHERE polrelid=target)
      OR (SELECT count(*) FROM pg_attribute WHERE attrelid=target AND attnum>0 AND NOT attisdropped
        AND nullif(btrim(col_description(target,attnum)),'') IS NOT NULL AND NOT atthasdef AND attnotnull
        AND (attname='config_version' AND atttypid='integer'::regtype OR
          attname IN ('chat_steps','lookup_steps','analysis_steps','team_steps','project_steps') AND atttypid='smallint'::regtype))<>6
      OR (SELECT count(*) FROM pg_constraint WHERE conrelid=target AND convalidated AND conenforced
          AND contype IN ('p','c'))<>7
      OR EXISTS(SELECT FROM unnest(ARRAY['pilot_agent_admin','pilot_worker','pilot_app']) r
          WHERE has_any_column_privilege(r,target,'SELECT,INSERT,UPDATE,REFERENCES')
             OR has_table_privilege(r,target,'DELETE,TRUNCATE,TRIGGER'))
      OR (SELECT count(*) FROM pg_constraint WHERE conrelid IN ('app.agent_run'::regclass,'app.agent_step_event'::regclass,
        'app.agent_policy'::regclass,'app.chat_usage'::regclass) AND convalidated AND conenforced
        AND pg_get_expr(conbin,conrelid) IN ('((step_no >= 1) AND (step_no <= 32))','((max_steps >= 1) AND (max_steps <= 32))'))<>4
      OR (SELECT count(*) FROM pg_proc WHERE oid IN ('app.agent_limits_snapshot()'::regprocedure,
         'app.agent_limits_save(uuid,integer,integer,integer,integer,integer,integer)'::regprocedure,
         'app.agent_run_limits()'::regprocedure) AND proowner='pilot_owner'::regrole AND prosecdef
         AND proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND obj_description(oid,'pg_proc') IS NOT NULL
         AND has_function_privilege('pilot_app',oid,'EXECUTE')=(proname='agent_run_limits')
         AND has_function_privilege('pilot_agent_admin',oid,'EXECUTE')=(proname<>'agent_run_limits')
         AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE'))<>3
    THEN RAISE EXCEPTION '长任务约束、分级上限或权限异常'; END IF;
END $$;
