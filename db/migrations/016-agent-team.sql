-- 只切换空闲账本。迁移器已持有互斥锁，表锁覆盖在途检查与索引更换，历史终态不改写。
LOCK TABLE app.agent_run,app.chat_usage IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM app.chat_usage WHERE status_code=10)
       OR EXISTS(SELECT FROM app.agent_run WHERE stage_code IN (10,20,30))
    THEN RAISE EXCEPTION '尚有待核实请求或未交付任务，请核对原单后再升级'; END IF;
END $$;

ALTER TABLE app.chat_usage ADD CONSTRAINT ck_chat_usage_team_step CHECK (
    status_code<>10 OR CASE
        WHEN template_version BETWEEN 22 AND 24 THEN step_no BETWEEN 2 AND 6
        WHEN template_version=26 THEN step_no=1
        WHEN template_version=27 THEN step_no=2
        ELSE true END);
COMMENT ON CONSTRAINT ck_chat_usage_team_step ON app.chat_usage IS
    '仅限制待核实请求。22/23/24 只用步骤 2 至 6，26 只用步骤 1，27 只用步骤 2。历史终态保留。';
COMMENT ON COLUMN app.chat_usage.template_version IS
    '对话模板版本号，正整数，无默认值，不能为空。协作版本 21=调度，22=数据分析，23=清单核查，24=报表整理，25=独立复核，26=方案起草，27=风险评估，28=综合答复。';
DROP INDEX app.ux_chat_usage_pending;
CREATE UNIQUE INDEX ux_chat_usage_pending ON app.chat_usage(employee_id,event_key)
    WHERE status_code=10 AND template_version NOT IN (22,23,24,26,27);
COMMENT ON INDEX app.ux_chat_usage_pending IS
    '每名员工每条原消息最多一笔串行待核实请求，含调度、复核和综合答复。并行请求仍按原主键逐步去重。';

-- 部分索引本身不能阻止串行和并行各插入一笔。按原事件串行核对登记，调用时已释放事务锁。
CREATE FUNCTION app.guard_chat_batch() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    -- 等锁后必须读到先提交的登记；事务级快照可能遗漏另一批已提交的行。
    IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted')
    THEN RAISE EXCEPTION '模型登记需要 READ COMMITTED 事务' USING ERRCODE='25000'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.employee_id::text||':'||NEW.event_key,746218));
    IF EXISTS(SELECT FROM app.chat_usage
        WHERE employee_id=NEW.employee_id AND event_key=NEW.event_key AND status_code=10
          AND step_no<>NEW.step_no AND NOT (
              (NEW.template_version BETWEEN 22 AND 24 AND template_version BETWEEN 22 AND 24)
              OR (NEW.template_version IN (26,27) AND template_version IN (26,27))))
    THEN RAISE EXCEPTION '同一原消息有其他批次待核实' USING ERRCODE='23514'; END IF;
    RETURN NULL;
END $$;
COMMENT ON FUNCTION app.guard_chat_batch() IS '按本人员工及原消息加事务锁，阻止两类协作或串行与协作混登。沿用调用方权限和行级隔离。';
REVOKE ALL ON FUNCTION app.guard_chat_batch() FROM PUBLIC;
CREATE TRIGGER chat_batch_guard AFTER INSERT ON app.chat_usage
    FOR EACH ROW WHEN (NEW.status_code=10) EXECUTE FUNCTION app.guard_chat_batch();
COMMENT ON TRIGGER chat_batch_guard ON app.chat_usage IS '仅检查已通过员工策略的待核实登记，同一批次的各步分别结算。';
INSERT INTO app.schema_migration(version_no) VALUES (16);
