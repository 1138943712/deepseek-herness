LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '升级前需排空在途请求'; END IF;
END $$;
COMMENT ON COLUMN app.chat_usage.template_version IS
    '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复，29=协作决策，30=最终答案校验，31=批量生图意图，32=批量生图决策，33=以图生图决策，34=动态规划，35=只读工具选择，36=工具结果核对。';
-- 服务地址、凭据、员工授权与字段只在部署清单。管理端只能对清单中预先批准的工具进一步收窄。
CREATE TABLE app.agent_connector_policy (
    config_version integer CONSTRAINT pk_agent_connector_policy PRIMARY KEY,
    manifest_hash text NOT NULL,
    enabled text[] NOT NULL,
    CONSTRAINT ck_connector_version CHECK(config_version>1),
    CONSTRAINT ck_connector_manifest CHECK(manifest_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_connector_enabled CHECK(cardinality(enabled)<=16 AND
      (cardinality(enabled)=0 OR (array_ndims(enabled)=1 AND array_lower(enabled,1)=1
         AND array_position(enabled,NULL) IS NULL AND
         array_to_string(enabled,',') ~ '^[a-z][a-z0-9_]{0,30}(,[a-z][a-z0-9_]{0,30})*$')))
);
COMMENT ON TABLE app.agent_connector_policy IS '每行是一个已审计的全局外接只读工具策略版本。无记录默认全关，运行角色不能直接读取。';
COMMENT ON COLUMN app.agent_connector_policy.config_version IS '全局配置版本，关联同一版本的管理员运维审计。无默认值，不能为空。';
COMMENT ON COLUMN app.agent_connector_policy.manifest_hash IS '只读工具部署清单的摘要。清单变化后旧授权自动失效。无默认值，不能为空。';
COMMENT ON COLUMN app.agent_connector_policy.enabled IS '准许运行的工具外部标识符集合，最多 16 项，空数组表示全关。无默认值，不能为空。';
ALTER TABLE app.agent_connector_policy ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app.agent_connector_snapshot() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT jsonb_build_object('configVersion',s.config_version,'manifestHash',p.manifest_hash,
      'enabled',coalesce(p.enabled,ARRAY[]::text[]))
      FROM app.agent_settings s LEFT JOIN app.agent_connector_policy p ON p.config_version<=s.config_version
      WHERE s.singleton=1 ORDER BY p.config_version DESC LIMIT 1
$$;
CREATE FUNCTION app.agent_connector_save(p_request uuid,p_version integer,p_hash text,p_enabled text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE hours integer;
BEGIN
    SELECT recovery_hours INTO STRICT hours FROM app.agent_settings WHERE singleton=1 FOR UPDATE;
    PERFORM 1 FROM app.agent_setting_save(p_request,hours,p_version);
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF cardinality(p_enabled)>16 OR EXISTS(
        SELECT FROM unnest(p_enabled) x WHERE x IS NULL OR x !~ '^[a-z][a-z0-9_]{0,30}$')
       OR cardinality(p_enabled)<>(SELECT count(DISTINCT x) FROM unnest(p_enabled) x)
    THEN RAISE EXCEPTION '工具标识必须有效且互异' USING ERRCODE='23514'; END IF;
    INSERT INTO app.agent_connector_policy(config_version,manifest_hash,enabled) VALUES(p_version+1,p_hash,p_enabled);
    RETURN app.agent_connector_snapshot();
END $$;
CREATE FUNCTION app.agent_connector_permitted(p_version integer,p_hash text,p_tool text,p_slot integer,p_auth integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT coalesce((
      SELECT s.config_version=p_version AND p.manifest_hash=p_hash AND p_tool=ANY(p.enabled)
      FROM app.agent_settings s JOIN app.agent_connector_policy p ON p.config_version<=s.config_version
      JOIN app.employee_binding b ON b.employee_id=app.employee_id() AND b.slot_code=p_slot
        AND b.status_code=10 AND b.auth_version=p_auth
      WHERE s.singleton=1 ORDER BY p.config_version DESC LIMIT 1
    ),false)
$$;
COMMENT ON FUNCTION app.agent_connector_snapshot IS '独立管理员读取当前清单授权，不返回地址、员工身份或密钥。';
COMMENT ON FUNCTION app.agent_connector_save IS '按预期版本保存清单内的工具授权并写审计，冲突仅审计拒绝。';
COMMENT ON FUNCTION app.agent_connector_permitted IS '仅核对本人员工的绑定、槽位、授权版本、清单和工具，未授权一律返回假。';
REVOKE ALL ON FUNCTION app.agent_connector_snapshot(),app.agent_connector_save(uuid,integer,text,text[]),
    app.agent_connector_permitted(integer,text,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_connector_snapshot(),app.agent_connector_save(uuid,integer,text,text[]) TO pilot_agent_admin;
GRANT EXECUTE ON FUNCTION app.agent_connector_permitted(integer,text,text,integer,integer) TO pilot_app;
INSERT INTO app.schema_migration(version_no) VALUES(24);
