import { limitsPath, isAgentLimits, type AgentLimits } from '../../packages/contracts/agent-limits.ts'
import { budgetPath, isAgentBudget, type AgentBudget } from '../../packages/contracts/agent-budget.ts'
import { connectorsPath, isConnectorChange, isConnectorList, type ConnectorChange } from '../../packages/contracts/connectors.ts'
import { connectorView, deployedConnectors } from './connector-manifest.ts'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Pool } from 'pg'
import {
  agentCostsPath, agentDeliveriesPath, agentOverviewPath, agentPolicyPath, agentSettingsPath, agentToolCodes,
  isAgentCosts, isAgentDeliveries, isAgentOverview, isAgentPolicy, isAgentSettings, type AgentPolicy, type AgentSettings,
} from '../../packages/contracts/agent-settings.ts'
import { parseAgentPolicy } from './agent-settings-runtime.ts'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'
import { authPaths, type SessionData } from '../../packages/contracts/session.ts'
import { challenge, cookie, expireCookie, lifetime, sid, verifyPassword } from './auth.ts'
import { reply } from './http.ts'
import { readInput } from './memory-api.ts'
import { Rejected } from './store.ts'

/** 该数据库角色无表权限，无员工绑定。仅读匿名统计和策略、保存并审计、追加认证审计。 */
export function adminStore() {
  const record = readFileSync('/run/secrets/login_admin','utf8').trim()
  if (record === 'disabled') return
  if (!/^[0-9a-f]{32}\.[0-9a-f]{128}$/u.test(record)) throw Error('管理员登录配置异常')
  const pool = new Pool({
    host:'db', port:5432, database:'pilot', user:'pilot_agent_admin', max:2,
    password:readFileSync('/run/secrets/db_agent_admin','utf8').trim(),
    connectionTimeoutMillis:5000, statement_timeout:5000, lock_timeout:2500,
  })
  pool.on('error', () => console.error('管理配置数据库连接异常'))
  function parse(row:unknown) {
    if (!isAgentSettings(row)) throw Error('管理配置异常')
    return row
  }
  const fields = 'SELECT recovery_hours AS "recoveryHours",config_version AS "configVersion" FROM app.'
  return {
    verify: (password:string) => verifyPassword(password,record),
    async audit(id:string,action:number,outcome:number,reason:number|null) {
      await pool.query('SELECT app.agent_admin_event($1,$2,$3,$4)',[id,action,outcome,reason])
    },
    async read() {
      const result = await pool.query(fields + 'agent_setting_snapshot()')
      return parse(result.rows[0])
    },
    async save(id:string,value:AgentSettings) {
      const result = await pool.query(fields + 'agent_setting_save($1,$2,$3)',[id,value.recoveryHours,value.configVersion])
      // 旧版本返回空集，拒绝记录已在数据库事务内提交。
      return result.rowCount ? parse(result.rows[0]) : undefined
    },
    async limits(id:string,change?:AgentLimits) {
      const result=await (change
        ? pool.query<{policy:unknown}>('SELECT app.agent_limits_save($1,$2,$3,$4,$5,$6,$7) AS policy',
            [id,change.configVersion,change.chat,change.lookup,change.analysis,change.team,change.project])
        : pool.query<{policy:unknown}>('SELECT app.agent_limits_snapshot() AS policy'))
      const value=result.rows[0]?.policy
      if(value===null && change) return
      if(!isAgentLimits(value)) throw Error('分级步数设置异常')
      return value
    },
    async budget(id:string,change?:AgentBudget) {
      const result=await (change
        ? pool.query<{policy:unknown}>('SELECT app.agent_budget_save($1,$2,$3,$4,$5) AS policy',
            [id,change.configVersion,change.taskCny,change.dayCny,change.parallelLimit])
        : pool.query<{policy:unknown}>('SELECT app.agent_budget_snapshot() AS policy'))
      const value=result.rows[0]?.policy
      if(value===null && change) return
      if(!isAgentBudget(value)) throw Error('金额与并发设置异常')
      return value
    },
    async connectors(id:string,change?:ConnectorChange) {
      const manifest=deployedConnectors()
      if(change && manifest.hash!==change.manifestHash) throw new Rejected(Reason.StaleVersion)
      if(change?.enabled.some(tool=>!manifest.items.some(source=>source.id===tool))) throw new Rejected(Reason.InvalidField)
      const result=await (change
        ? pool.query<{policy:unknown}>('SELECT app.agent_connector_save($1,$2,$3,$4) AS policy',
            [id,change.configVersion,manifest.hash,change.enabled])
        : pool.query<{policy:unknown}>('SELECT app.agent_connector_snapshot() AS policy'))
      const value=result.rows[0]?.policy
      return value===null?undefined:connectorView(manifest,value)
    },
    async policy() {
      const result=await pool.query<{policy:unknown}>('SELECT app.agent_policy_snapshot() AS policy')
      return parseAgentPolicy(result.rows[0]?.policy)
    },
    async savePolicy(id:string,value:AgentPolicy) {
      const disabled=Object.entries(agentToolCodes).filter(([name])=>!value.tools[name]).map(([,code])=>code).sort((a,b)=>a-b)
      const result=await pool.query<{policy:unknown}>(
        'SELECT app.agent_policy_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS policy',
        [id,value.recoveryHours,value.configVersion,value.maxSteps,value.budgetMs,value.requestTimeoutMs,
          value.maxTokens,value.maxCorrections,value.maxReplans,value.readRetries,value.memoryEnabled,disabled])
      return result.rows[0]?.policy===null ? undefined : parseAgentPolicy(result.rows[0]?.policy)
    },
    async costs() {
      const result=await pool.query<{costs:unknown}>('SELECT app.agent_cost_summary() AS costs')
      const data={currency:'CNY',windowHours:24,groups:result.rows[0]?.costs}
      if (!isAgentCosts(data)) throw Error('费用汇总格式异常')
      return data
    },
    async deliveries() {
      const result=await pool.query<{groups:unknown}>('SELECT app.agent_delivery_summary() AS groups')
      return {currency:'CNY',windowHours:24,groups:result.rows[0]?.groups}
    },
    async overview() {
      const result=await pool.query<{days:unknown}>('SELECT app.agent_overview() AS days')
      const data=result.rows[0]?.days
      if (!isAgentOverview(data)) throw Error('运行概览格式异常')
      return data
    },
    close: () => pool.end(),
  }
}
type FullAdmin = NonNullable<ReturnType<typeof adminStore>>
export type AdminStore = Omit<FullAdmin,'connectors'|'budget'|'limits'> & Partial<Pick<FullAdmin,'connectors'|'budget'|'limits'>>
interface AdminSession { id:string; csrf:string; expires:number; lastUsed:number }
const idle = 30 * 60_000
const token = () => randomBytes(32).toString('base64url')

/** 只在本机监听器构造。会话从不进入员工路由表，无 WebSocket 及上游访问路径。 */
export function adminSessions(store:AdminStore) {
  const sessions = new Map<string,AdminSession>()
  const attempts:number[] = []
  let signingIn = false
  function valid(session:AdminSession) {
    if (sessions.get(session.id) !== session) return false
    if (Date.now()<Math.min(session.expires,session.lastUsed+idle)) return true
    sessions.delete(session.id)
    return false
  }
  function current(req:IncomingMessage) {
    const session = sessions.get(cookie(req,sid))
    return session && valid(session) ? session : undefined
  }
  function sweep() {
    for (const session of sessions.values()) valid(session)
  }
  async function login(password:string,res:ServerResponse,id:string) {
    const now = Date.now()
    while (attempts.length && attempts[0]<=now-60_000) attempts.shift()
    if (signingIn || attempts.length>=6) {
      await store.audit(id,AuditAction.Login,AuditOutcome.Denied,Reason.TooFrequent)
      throw new Rejected(Reason.TooFrequent)
    }
    attempts.push(now)
    signingIn = true
    try {
      if (!await store.verify(password)) {
        await store.audit(id,AuditAction.Login,AuditOutcome.Denied,Reason.Unauthenticated)
        throw new Rejected()
      }
      await store.audit(id,AuditAction.Login,AuditOutcome.Success,null)
      if (res.destroyed) return
      const session:AdminSession = {id:token(),csrf:token(),expires:now+lifetime,lastUsed:now}
      sessions.set(session.id,session)
      res.setHeader('Set-Cookie',[sid+'='+session.id+'; HttpOnly; Path=/; SameSite=Strict',expireCookie(challenge)])
      reply(res,null,'登录成功')
    } finally { signingIn = false }
  }
  async function handle(req:IncomingMessage,res:ServerResponse,url:URL,id:string,session:AdminSession) {
    if (url.pathname===authPaths.session && req.method==='GET') {
      const data:SessionData = {username:'admin',csrf:session.csrf,canManageAgent:true}
      return reply(res,data,'已检查登录状态')
    }
    const closing = url.pathname===authPaths.logout && req.method==='POST'
    try {
      if(url.pathname===limitsPath) {
        if(!store.limits || req.headers['x-csrf-token']!==session.csrf) throw new Rejected(Reason.Forbidden)
        if(url.search || req.method!=='GET' && req.method!=='PATCH' ||
          req.method==='GET' && (req.headers['transfer-encoding'] || Number(req.headers['content-length']??0)))
          throw new Rejected(Reason.InvalidField)
        const body=req.method==='PATCH'?await readInput(req):undefined
        if(req.method==='PATCH' && !isAgentLimits(body)) throw new Rejected(Reason.InvalidField)
        if(!valid(session)) throw new Rejected()
        session.lastUsed=Date.now()
        const result=await store.limits(id,isAgentLimits(body)?body:undefined)
        if(!valid(session)) throw new Rejected()
        if(!result) return reply(res,null,'配置已更新，请重新读取分级步数',Reason.StaleVersion)
        if(!isAgentLimits(result)) throw Error('分级步数格式异常')
        return reply(res,result,body?'分级步数设置已保存':'已读取分级步数')
      }
      if(url.pathname===budgetPath) {
        if(!store.budget || req.headers['x-csrf-token']!==session.csrf) throw new Rejected(Reason.Forbidden)
        if(url.search || req.method!=='GET' && req.method!=='PATCH' ||
          req.method==='GET' && (req.headers['transfer-encoding'] || Number(req.headers['content-length']??0)))
          throw new Rejected(Reason.InvalidField)
        const body=req.method==='PATCH'?await readInput(req):undefined
        if(req.method==='PATCH' && !isAgentBudget(body)) throw new Rejected(Reason.InvalidField)
        if(!valid(session)) throw new Rejected()
        session.lastUsed=Date.now()
        const result=await store.budget(id,isAgentBudget(body)?body:undefined)
        if(!valid(session)) throw new Rejected()
        if(!result) return reply(res,null,'配置已更新，请重新读取预算',Reason.StaleVersion)
        if(!isAgentBudget(result)) throw Error('预算格式异常')
        return reply(res,result,body?'预算设置已保存':'已读取预算')
      }
      if(url.pathname===connectorsPath) {
        if(!store.connectors || req.headers['x-csrf-token']!==session.csrf) throw new Rejected(Reason.Forbidden)
        if(url.search || req.method!=='GET' && req.method!=='PATCH' ||
          req.method==='GET' && (req.headers['transfer-encoding'] || Number(req.headers['content-length']??0)))
          throw new Rejected(Reason.InvalidField)
        const body=req.method==='PATCH'?await readInput(req):undefined
        if(req.method==='PATCH' && !isConnectorChange(body)) throw new Rejected(Reason.InvalidField)
        if(!valid(session)) throw new Rejected()
        session.lastUsed=Date.now()
        const result=await store.connectors(id,isConnectorChange(body)?body:undefined)
        if(!valid(session)) throw new Rejected()
        if(!result) return reply(res,null,'配置已更新，请重新发现工具',Reason.StaleVersion)
        if(!isConnectorList(result)) throw Error('工具清单格式异常')
        return reply(res,result,body?'工具授权已保存':'已检查已部署的工具')
      }
      const policy=url.pathname===agentPolicyPath
      const costs=url.pathname===agentCostsPath
      const deliveries=url.pathname===agentDeliveriesPath
      const overview=url.pathname===agentOverviewPath
      const readOnly=overview || costs || deliveries
      if (url.pathname!==agentSettingsPath && !policy && !readOnly && !closing) throw new Rejected(Reason.Forbidden)
      if (req.headers['x-csrf-token']!==session.csrf) throw new Rejected(Reason.Forbidden)
      if (url.search) throw new Rejected(Reason.InvalidField)
      if (closing) {
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length']??0)) throw new Rejected(Reason.InvalidField)
        sessions.delete(session.id)
        res.setHeader('Set-Cookie',expireCookie(sid))
        await store.audit(id,AuditAction.Logout,AuditOutcome.Success,null)
        return reply(res,null,'已退出登录')
      }
      if (req.method!=='GET' && (req.method!=='PATCH' || readOnly)) throw new Rejected(Reason.InvalidField)
      if (req.method==='GET' && (req.headers['transfer-encoding'] || Number(req.headers['content-length']??0)))
        throw new Rejected(Reason.InvalidField)
      const change = req.method==='PATCH' ? await readInput(req) : undefined
      if (req.method==='PATCH' && !(policy?isAgentPolicy(change):isAgentSettings(change))) throw new Rejected(Reason.InvalidField)
      if (!valid(session)) throw new Rejected()
      session.lastUsed = Date.now()
      const result = deliveries ? await store.deliveries()
        : costs ? await store.costs()
        : overview ? await store.overview()
        : policy ? (isAgentPolicy(change) ? await store.savePolicy(id,change) : await store.policy())
          : isAgentSettings(change) ? await store.save(id,change) : await store.read()
      if (!valid(session)) throw new Rejected()
      if (deliveries && !isAgentDeliveries(result)) throw Error('交付汇总格式异常')
      if (!result) return reply(res,null,'配置已更新，请核对最新设置',Reason.StaleVersion)
      reply(res,result,change?'设置已保存':'查询成功')
    } catch (error) {
      const denied = error instanceof Rejected
      await store.audit(id,closing?AuditAction.Logout:AuditAction.Operations,
        denied?AuditOutcome.Denied:AuditOutcome.Error,denied?error.code:Reason.Unavailable)
      throw error
    }
  }
  return {current,sweep,login,handle,close:store.close}
}
