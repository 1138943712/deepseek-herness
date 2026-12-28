import { createHash, randomInt } from 'node:crypto'
import type { PoolClient } from 'pg'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'
import { MemoryKind as Kind, MemoryStatus as Status, topicLabels } from '../../packages/contracts/memory-codes.ts'
import { isMemory, type Memory, type Mutation, type Page, type Reference } from '../../packages/contracts/memory.ts'
import { analyze, relevant, validateEdit, type Candidate, type Scope } from '../../packages/contracts/memory-rules.ts'
import { Rejected } from './store.ts'

export const digest = (...parts:string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export interface EventKey { eventKey:string; sessionKey:string }
type Rule = Scope & {kindCode:number;topicCode:number;ruleText:string}
type Current = Memory & {opposeCount:number;lastUsed:string|null}
const columns = `v.memory_id::text AS "memoryId", v.version_no AS "versionNo", v.kind_code AS "kindCode",
  v.status_code AS "statusCode",v.topic_code AS "topicCode", v.rule_text AS "ruleText",v.category,v.platform,
  v.shop,v.purpose,v.product,v.support_count AS "supportCount",v.oppose_count AS "opposeCount",
  v.miss_count AS "missCount",v.confirmed_at::text AS "confirmedAt",
  u.total AS "useCount",u.recent AS "lastUsed"`
const source = `FROM app.memory_version v CROSS JOIN LATERAL (
    SELECT count(*)::int AS total,max(created_at)::text AS recent FROM app.memory_use
    WHERE employee_id=v.employee_id AND memory_id=v.memory_id AND version_no=v.version_no
  ) u`
function decode(row: Current): Current {
  const item = {...row,topic:topicLabels[row.topicCode],confirmedAt:new Date(row.confirmedAt).toISOString()}
  if (!isMemory(present(item)) || !Number.isInteger(item.opposeCount)) throw new Rejected(Reason.Unavailable)
  return item
}
export function present({opposeCount,lastUsed,...entry}: Current): Memory { return entry }

export function ranked(rows:Current[],text:string,analysis:ReturnType<typeof analyze>,
  supplement?:{topics:readonly number[]; known:readonly Memory[]}) {
  const specificity = (x:Current) => [x.category,x.platform,x.shop,x.purpose,x.product].filter(Boolean).length
  const score = (x:Current) => {
    const recent = Math.max(Date.parse(x.confirmedAt),x.lastUsed ? Date.parse(x.lastUsed) : 0)
    return (x.supportCount+1)/(x.supportCount+x.opposeCount+2) * (recent < Date.now()-180*86400000 ? 0.5 : 1)
  }
  const ordered = rows.filter(x => x.statusCode===Status.Active && relevant(x,text,analysis,supplement?.topics)
    && (!supplement || validateEdit(x.topicCode,x.ruleText)===x.ruleText))
    .sort((x,y) => specificity(y)-specificity(x) || score(y)-score(x) ||
      Date.parse(y.confirmedAt)-Date.parse(x.confirmedAt) || x.memoryId.localeCompare(y.memoryId))
  const chosen:Current[] = []
  const known = supplement?.known ?? []
  let length = known.reduce((sum,row)=>sum+row.ruleText.length,0)
  for (const row of ordered) {
    const max = row.kindCode===Kind.Warning ? 3 : 6
    const included = [...known,...chosen]
    if (included.some(x => x.topicCode===row.topicCode) ||
        included.filter(x=>x.kindCode===row.kindCode).length>=max || length+row.ruleText.length>1200) continue
    chosen.push(row)
    length+=row.ruleText.length
  }
  return chosen
}

/** 只能在 store.transaction 已核验员工身份的同一连接中使用。无外部 I/O。 */
export function memoryStore(db: PoolClient, employee:string, requestId:string) {
  const run = (sql:string, ...params:unknown[])=>db.query(sql,[employee,...params])
  // 序列化同一员工的短事务，先锁绑定，再锁员工。并发首次录入不存在可锁定的规则行。
  const lock = () => run('SELECT pg_advisory_xact_lock(746219, $1::int)')
  async function audit(id:string) {
    await db.query('SELECT app.audit($1,$2,$3,$4,NULL)',[requestId,AuditAction.MemoryChange,AuditOutcome.Success,id])
  }
  async function claim(event:EventKey) {
    const result = await run(`INSERT INTO app.memory_event(employee_id,event_key,session_key) VALUES ($1,$2,$3)
      ON CONFLICT DO NOTHING`, event.eventKey,event.sessionKey)
    return result.rowCount===1
  }
  const visible = `v.status_code<>40 AND (v.status_code<>10 OR v.confirmed_at>now()-interval '720 hours')`
  async function current(id:string) {
    const r = await db.query<Current>(`SELECT `+columns+' '+source+` WHERE v.employee_id=$1 AND v.memory_id=$2 AND `+
      visible+' ORDER BY v.version_no DESC',[employee,id])
    return r.rows.map(decode)
  }
  async function detail(id:string) {
    const [item]=await current(id)
    if (!item) throw new Rejected(Reason.NotFound)
    return present(item)
  }
  async function list(query: Page) {
    const {kindCode,pageNum,pageSize}=query
    const filter = `v.employee_id=$1 AND `+visible+
      ` AND ($2::int IS NULL OR v.kind_code=$2 OR ($2=20 AND v.kind_code=30))`
    const r = await db.query<{total:number;items:Current[]}>(`SELECT
      (SELECT count(*)::int FROM app.memory_version v WHERE `+filter+`) AS total,
      ARRAY(SELECT row_to_json(item) FROM (SELECT `+columns+' '+source+' WHERE '+filter+`
      ORDER BY v.created_at DESC,v.memory_id DESC,v.version_no DESC LIMIT $3 OFFSET $4) item) AS items`,
      [employee,kindCode??null,pageSize,(pageNum-1)*pageSize])
    const {total,items}=r.rows[0]
    return {list:items.map(decode).map(present),total,pageNum,pageSize}
  }
  async function replace(id:string,rule:Rule,status:number,support:number) {
    // 待观察不替换已生效版本。版本号包含过期版本的撤回记录，避免旧操作命中新版本。
    await run(`UPDATE app.memory_version SET status_code=40 WHERE employee_id=$1 AND memory_id=$2
      AND (status_code=10 OR ($3::int<>10 AND status_code IN (20,30)))`,id,status)
    const row = await run(`INSERT INTO app.memory_version(employee_id,memory_id,version_no,status_code,kind_code,
        topic_code,category,platform,shop,purpose,product,rule_text,support_count)
      SELECT $1,$2,COALESCE(max(prior.version_no),0)+1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12 FROM (
        SELECT version_no FROM app.memory_version WHERE employee_id=$1 AND memory_id=$2
        UNION ALL SELECT version_no FROM app.memory_withdrawal WHERE employee_id=$1 AND memory_id=$2
      ) prior RETURNING version_no`,id,status,rule.kindCode,rule.topicCode,rule.category,rule.platform,rule.shop,
      rule.purpose,rule.product,rule.ruleText,support)
    return {memoryId:id,versionNo:Number(row.rows[0].version_no)}
  }
  async function evidence(event:EventKey,ref:Reference,basis:string,excerpt:string|null) {
    await run(`INSERT INTO app.memory_evidence(employee_id,event_key,memory_id,version_no,basis_key,excerpt)
      VALUES ($1,$2,$3,$4,$5,$6)`,event.eventKey,ref.memoryId,ref.versionNo,basis,excerpt)
  }
  async function learn(event:EventKey,rule:Candidate) {
    const found=await run(`SELECT memory_id::text FROM app.memory_version WHERE employee_id=$1 AND kind_code=$2
      AND topic_code=$3 AND category=$4 AND platform=$5 AND shop=$6 AND purpose=$7 AND product=$8
      AND status_code<>40 ORDER BY version_no DESC LIMIT 1`,rule.kindCode,rule.topicCode,rule.category,
      rule.platform,rule.shop,rule.purpose,rule.product)
    const id:string = found.rows[0]?.memory_id ?? String(randomInt(1_000_000_000,100_000_000_000_000))
    const existing = found.rows.length ? await current(id) : []
    const same = existing.find(x=>x.ruleText===rule.ruleText && x.statusCode!==Status.Disabled)
    const basis = rule.kindCode===Kind.Personal ? event.sessionKey : digest('product',rule.basisProduct)
    const known = rule.kindCode===Kind.Personal || !!rule.basisProduct
    let ref:Reference
    if (same) {
      const prior=await run(`SELECT 1 FROM app.memory_evidence WHERE employee_id=$1 AND memory_id=$2
          AND version_no=$3 AND basis_key=$4 LIMIT 1`,id,same.versionNo,basis)
      // 未知商品的重复反馈不能算独立商品。首次已知商品也只是第一件。
      const increment = known && !prior.rowCount ? 1 : 0
      const support = Math.max(rule.explicit ? 2 : 0,same.supportCount+increment)
      if (same.statusCode===Status.Pending && support>=2) {
        await run('UPDATE app.memory_version SET status_code=40 WHERE employee_id=$1 AND memory_id=$2 AND status_code IN (20,30)',id)
      }
      const result=await run(`UPDATE app.memory_version SET support_count=$4,confirmed_at=clock_timestamp(),
        status_code=CASE WHEN $4>=2 THEN 20 ELSE status_code END WHERE employee_id=$1 AND memory_id=$2
        AND version_no=$3 AND status_code=$5`,id,same.versionNo,support,same.statusCode)
      if(result.rowCount!==1) throw new Rejected(Reason.StaleVersion)
      ref={memoryId:id,versionNo:same.versionNo}
    } else {
      const previous=existing.find(x=>x.statusCode===Status.Active)
      if (previous && !rule.explicit) {
        await run(`UPDATE app.memory_version SET oppose_count=oppose_count+1 WHERE employee_id=$1
          AND memory_id=$2 AND version_no=$3 AND status_code=20`,id,previous.versionNo)
      }
      ref=await replace(id,rule,rule.explicit?Status.Active:Status.Pending,rule.explicit?2:known?1:0)
    }
    await evidence(event,ref,basis,rule.excerpt)
    await audit(id)
    return ref
  }
  async function mutate(edit: Mutation) {
    const {memoryId:id,versionNo}=edit
    const rows=await current(id)
    if(!rows.length) throw new Rejected(Reason.NotFound)
    const row=rows.find(r=>r.versionNo===versionNo)
    if(!row || (edit.action==='remove' && rows[0].versionNo!==versionNo)) throw new Rejected(Reason.StaleVersion)
    if(edit.action==='remove') {
      const result=await run('DELETE FROM app.memory_version WHERE employee_id=$1 AND memory_id=$2',id)
      if (!result.rowCount) throw new Rejected(Reason.StaleVersion)
      await audit(id)
      return null
    }
    const text=edit.action==='edit' ? validateEdit(row.topicCode,edit.ruleText) : row.ruleText
    if (!text) throw new Rejected(Reason.InvalidField)
    const next=edit.action==='edit' ? Status.Active : edit.statusCode
    if (edit.action==='status' && next===row.statusCode) throw new Rejected(Reason.StaleVersion)
    const ref=await replace(id,{...row,ruleText:text},next,next===Status.Active?Math.max(2,row.supportCount):row.supportCount)
    await audit(id)
    return detail(ref.memoryId)
  }
  async function active(analysis:ReturnType<typeof analyze>, topics?:readonly number[]) {
    if (analysis.skip) return []
    const {category,platform,shop,purpose,product}=analysis.scope
    const rows=await db.query<Current>('SELECT '+columns+' '+source+` WHERE v.employee_id=$1 AND v.status_code=20
      AND v.category IN ('',$2) AND v.platform IN ('',$3) AND v.shop IN ('',$4)
      AND v.purpose IN ('',$5) AND v.product IN ('',$6)
      AND ($7::smallint[] IS NULL OR (v.kind_code=$8 AND v.topic_code=ANY($7)))`,
      [employee,category,platform,shop,purpose,product,topics??null,Kind.Personal])
    return rows.rows.map(decode)
  }
  /** 已有自动匹配时，只核实是否还有同一范围的其他可补查主题。此处不读取规则内容。 */
  async function availableTopics(scope:Scope,topics:readonly number[]) {
    if(!topics.length) return []
    const {category,platform,shop,purpose,product}=scope
    const {rows}=await db.query<{topic_code:number}>(`SELECT DISTINCT topic_code FROM app.memory_version
      WHERE employee_id=$1 AND status_code=$2 AND kind_code=$3 AND topic_code=ANY($4::smallint[])
        AND category IN ('',$5) AND platform IN ('',$6) AND shop IN ('',$7)
        AND purpose IN ('',$8) AND product IN ('',$9)`,
      [employee,Status.Active,Kind.Personal,topics,category,platform,shop,purpose,product])
    return rows.map(row=>row.topic_code)
  }
  /** 主动补查共用范围、顺序和预算。查看不增加使用次数。 */
  async function preferences(scope:Scope,overrides:number[],topics:readonly number[],known:readonly Memory[]) {
    if (!topics.length) return []
    const analysis={scope,overrides,candidates:[],skip:false,image:false,refresh:false}
    return ranked(await active(analysis,topics),'',analysis,{topics,known}).map(present)
  }
  /** 只登记成功回答中采用的详情，旧版本或已停用规则不可写入。 */
  async function adopt(event:EventKey,ref:Reference,version:number) {
    await run(`INSERT INTO app.memory_use(employee_id,event_key,memory_id,version_no,template_version)
      SELECT employee_id,$2,memory_id,version_no,$5 FROM app.memory_version
      WHERE employee_id=$1 AND memory_id=$3 AND version_no=$4 AND status_code=20
      ON CONFLICT DO NOTHING`,event.eventKey,ref.memoryId,ref.versionNo,version)
  }
  async function recall(event:EventKey,text:string,analysis:ReturnType<typeof analyze>,imageOnly=false,track=true) {
    const selected=ranked(await active(analysis),text,analysis).filter(x=>!imageOnly||x.kindCode!==Kind.Personal)
    if (track) for (const item of selected) {
      await run(`INSERT INTO app.memory_use(employee_id,event_key,memory_id,version_no,template_version)
        VALUES ($1,$2,$3,$4,1) ON CONFLICT DO NOTHING`,event.eventKey,item.memoryId,item.versionNo)
    }
    return selected.map(present)
  }
  return {lock,claim,current,detail,list,learn,mutate,recall,audit,preferences,availableTopics,adopt}
}
