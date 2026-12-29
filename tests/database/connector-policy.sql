\set ON_ERROR_STOP on
-- 只允许在本组指定的全新隔离集群内验证，事务完成后回滚。
BEGIN;
DO $$ BEGIN
    IF current_setting('pilot.connector_test',true) IS DISTINCT FROM 'new-cluster'
      OR EXISTS(SELECT FROM app.agent_connector_policy)
      OR (SELECT config_version FROM app.agent_settings)<>1
    THEN RAISE EXCEPTION '外接工具测试缺少隔离标记或安装基线'; END IF;
END $$;
SET LOCAL ROLE pilot_agent_admin;
DO $$ DECLARE token uuid:=gen_random_uuid(); val jsonb;
BEGIN
    IF app.agent_connector_snapshot() IS DISTINCT FROM '{"configVersion":1,"enabled":[],"manifestHash":null}'::jsonb
    THEN RAISE EXCEPTION '默认未关闭'; END IF;
    val:=app.agent_connector_save(token,1,repeat('a',64),ARRAY['sales']);
    IF val->>'configVersion' IS DISTINCT FROM '2' OR val->'enabled' IS DISTINCT FROM '["sales"]'::jsonb
    THEN RAISE EXCEPTION '未保存'; END IF;
    IF app.agent_connector_save(gen_random_uuid(),1,repeat('a',64),ARRAY['other']) IS NOT NULL
    THEN RAISE EXCEPTION '旧版本被覆盖'; END IF;
    BEGIN
        PERFORM app.agent_connector_save(token,2,repeat('a',64),ARRAY['other']);
        RAISE EXCEPTION '审计失败未回滚';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        PERFORM app.agent_connector_save(gen_random_uuid(),2,repeat('a',64),ARRAY['sales','sales']);
        RAISE EXCEPTION '重复标识未被拒绝';
    EXCEPTION WHEN check_violation THEN NULL; END;
    IF app.agent_connector_snapshot() IS DISTINCT FROM val THEN RAISE EXCEPTION '失败请求写入策略'; END IF;
END $$;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF app.agent_connector_permitted(2,repeat('a',64),'sales',10,1) THEN RAISE EXCEPTION '无身份越权'; END IF;
    PERFORM set_config('app.employee_id','101',true);
    IF NOT app.agent_connector_permitted(2,repeat('a',64),'sales',10,1)
      OR app.agent_connector_permitted(2,repeat('b',64),'sales',10,1)
      OR app.agent_connector_permitted(1,repeat('a',64),'sales',10,1)
      OR app.agent_connector_permitted(2,repeat('a',64),'other',10,1)
      OR app.agent_connector_permitted(2,repeat('a',64),'sales',20,1)
      OR app.agent_connector_permitted(2,repeat('a',64),'sales',10,2)
    THEN RAISE EXCEPTION 'A 授权判断异常'; END IF;
    PERFORM set_config('app.employee_id','102',true);
    IF app.agent_connector_permitted(2,repeat('a',64),'sales',10,1)
      OR NOT app.agent_connector_permitted(2,repeat('a',64),'sales',20,1)
    THEN RAISE EXCEPTION 'B 授权判断异常'; END IF;
    BEGIN
        PERFORM app.agent_connector_save(gen_random_uuid(),2,repeat('a',64),ARRAY['other']);
        RAISE EXCEPTION '员工可写';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL ROLE pilot_agent_admin;
SELECT app.agent_connector_save(gen_random_uuid(),2,repeat('a',64),ARRAY[]::text[]) IS NOT NULL AS saved;
SET LOCAL ROLE pilot_app;
DO $$ BEGIN
    IF app.agent_connector_permitted(3,repeat('a',64),'sales',20,1) THEN RAISE EXCEPTION '禁用未生效'; END IF;
END $$;
ROLLBACK;
