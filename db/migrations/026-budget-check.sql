DO $$ DECLARE target oid:='app.agent_budget'::regclass;
BEGIN
    IF NOT EXISTS(SELECT FROM pg_class WHERE oid=target AND relowner='pilot_owner'::regrole AND relrowsecurity
        AND obj_description(oid,'pg_class') IS NOT NULL)
      OR EXISTS(SELECT FROM pg_policy WHERE polrelid=target)
      OR (SELECT count(*) FROM pg_attribute WHERE attrelid=target AND attnum>0 AND NOT attisdropped
        AND nullif(btrim(col_description(target,attnum)),'') IS NOT NULL AND NOT atthasdef
        AND (attname,format_type(atttypid,atttypmod),attnotnull) IN (
          ('config_version','integer',true),('parallel_limit','smallint',true),
          ('task_cny','numeric(10,4)',false),('day_cny','numeric(10,4)',false)))<>4
      OR (SELECT count(*) FROM pg_constraint WHERE conrelid=target AND convalidated AND conenforced
          AND conname IN ('pk_agent_budget','ck_agent_budget_version','ck_agent_budget_task',
              'ck_agent_budget_day','ck_agent_budget_width'))<>5
      OR EXISTS(SELECT FROM unnest(ARRAY['pilot_agent_admin','pilot_worker','pilot_app']) r
          WHERE has_any_column_privilege(r,target,'SELECT,INSERT,UPDATE,REFERENCES')
             OR has_table_privilege(r,target,'DELETE,TRUNCATE,TRIGGER'))
      OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='app.chat_usage'::regclass AND tgenabled='O'
            AND tgname='agent_budget_guard' AND tgfoid='app.guard_agent_budget()'::regprocedure
            AND tgtype=7 AND pg_get_triggerdef(oid) LIKE '%WHEN ((new.status_code = 10))%')
      OR (SELECT count(*) FROM pg_proc WHERE oid IN ('app.agent_budget_snapshot()'::regprocedure,
         'app.agent_budget_save(uuid,integer,numeric,numeric,integer)'::regprocedure,
         'app.agent_parallel_limit()'::regprocedure,'app.guard_agent_budget()'::regprocedure)
         AND proowner='pilot_owner'::regrole AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog, pg_temp']
         AND obj_description(oid,'pg_proc') IS NOT NULL
         AND has_function_privilege('pilot_app',oid,'EXECUTE')=(proname='agent_parallel_limit')
         AND has_function_privilege('pilot_agent_admin',oid,'EXECUTE')=(proname IN ('agent_budget_snapshot','agent_budget_save'))
         AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE'))<>4
    THEN RAISE EXCEPTION 'Agent 金额策略、预占触发器或角色授权异常'; END IF;
END $$;
