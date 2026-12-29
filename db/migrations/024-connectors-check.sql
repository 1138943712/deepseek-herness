-- 迁移及再次启动共用检查，不要求部署外部服务。
DO $$ DECLARE
    target oid:='app.agent_connector_policy'::regclass;
    snapshot oid:='app.agent_connector_snapshot()'::regprocedure;
    save_policy oid:='app.agent_connector_save(uuid,integer,text,text[])'::regprocedure;
    permitted oid:='app.agent_connector_permitted(integer,text,text,integer,integer)'::regprocedure;
BEGIN
    IF NOT EXISTS(SELECT FROM pg_class WHERE oid=target AND relowner='pilot_owner'::regrole
                AND relrowsecurity AND obj_description(oid,'pg_class') IS NOT NULL)
      OR EXISTS(SELECT FROM pg_policy WHERE polrelid=target)
      OR (SELECT count(*) FROM pg_attribute WHERE attrelid=target AND attnum>0 AND NOT attisdropped
            AND attnotnull AND nullif(btrim(col_description(target,attnum)),'') IS NOT NULL
            AND (attname,atttypid) IN (('config_version','integer'::regtype),
                ('manifest_hash','text'::regtype),('enabled','text[]'::regtype)))<>3
      OR (SELECT count(*) FROM pg_constraint WHERE conrelid=target AND convalidated AND conenforced
            AND conname IN ('pk_agent_connector_policy','ck_connector_version','ck_connector_manifest','ck_connector_enabled'))<>4
      OR EXISTS(SELECT FROM unnest(ARRAY['pilot_app','pilot_agent_admin','pilot_worker']) r
            WHERE has_any_column_privilege(r,target,'SELECT,INSERT,UPDATE,REFERENCES')
              OR has_table_privilege(r,target,'DELETE,TRUNCATE,TRIGGER'))
      OR (SELECT count(*) FROM pg_proc WHERE oid IN (snapshot,save_policy,permitted) AND prosecdef
            AND proowner='pilot_owner'::regrole AND proconfig=ARRAY['search_path=pg_catalog, pg_temp']
            AND obj_description(oid,'pg_proc') IS NOT NULL
            AND has_function_privilege('pilot_app',oid,'EXECUTE')=(oid=permitted)
            AND has_function_privilege('pilot_agent_admin',oid,'EXECUTE')=(oid<>permitted)
            AND NOT has_function_privilege('pilot_worker',oid,'EXECUTE')
            AND NOT EXISTS(SELECT FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) e
                WHERE e.grantee=0 AND e.privilege_type='EXECUTE'))<>3
    THEN RAISE EXCEPTION '外接只读工具策略、授权或注释不匹配'; END IF;
END $$;
