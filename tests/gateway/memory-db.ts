/**
 * 专用 PostgreSQL 18 测试集群的记忆服务回归。手动传 --isolated 后执行，
 * 不启动 Web、后台作业或外部模型。全程使用一个受限连接，成功或失败都只回滚。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool, type PoolClient } from 'pg'
import { digest, memoryStore, type EventKey } from '../../apps/gateway/memory-store.ts'
import { Rejected } from '../../apps/gateway/store.ts'
import { BindingSlot, BindingStatus, Reason } from '../../packages/contracts/enums.ts'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { analyze, type Scope } from '../../packages/contracts/memory-rules.ts'
import type { Memory, Reference } from '../../packages/contracts/memory.ts'

type Store = ReturnType<typeof memoryStore>
type Binding = { employee_id: string, auth_version: number, slot_code: number }
const page = { pageNum: 1, pageSize: 100 }
let stage = '隔离环境检查'

function event(session: string, id: string): EventKey {
  return { eventKey: digest('fixture',session,id), sessionKey: digest('fixture',session) }
}

async function activate(db: PoolClient, binding: Binding) {
  await db.query("SELECT set_config('app.employee_id', $1, true)", [binding.employee_id])
  const { rows } = await db.query<{ active: boolean }>('SELECT app.binding_active($1) AS active', [binding.auth_version])
  assert.equal(rows[0]?.active, true)
  const store = memoryStore(db, binding.employee_id, randomUUID())
  await store.lock()
  return store
}

async function requireEmpty(db: PoolClient) {
  // 只查是否存在，不取出任何已有记忆、摘录、整理候选或用量。
  const { rows } = await db.query<{ occupied: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM app.memory_event)
      OR EXISTS (SELECT 1 FROM app.memory_version)
      OR EXISTS (SELECT 1 FROM app.memory_evidence)
      OR EXISTS (SELECT 1 FROM app.memory_use)
      OR EXISTS (SELECT 1 FROM app.memory_withdrawal)
      OR EXISTS (SELECT 1 FROM app.memory_review)
      OR EXISTS (SELECT 1 FROM app.memory_usage) AS occupied`)
  if (rows[0]?.occupied !== false) throw new Error('仅允许空白记忆库')
}

async function teach(store: Store, source: EventKey, text: string, context: Partial<Scope> = {}) {
  assert.ok(await store.claim(source), '新事件应可领取')
  const refs: Reference[] = []
  for (const rule of analyze(text, context).candidates) refs.push(await store.learn(source, rule))
  return refs
}

async function recall(store: Store, text: string, context: Partial<Scope> = {}) {
  const source = event('new-session', randomUUID())
  assert.ok(await store.claim(source))
  const rules = await store.recall(source, text, analyze(text, context))
  assert.equal(await store.claim(source), false)
  return rules
}

function topic(rules: Memory[], code: number) {
  const matching = rules.filter(rule => rule.topicCode === code)
  assert.ok(matching.length <= 1, '相同主题最多召回一条')
  return matching[0]
}

function denied(code: number) {
  return (error: unknown) => error instanceof Rejected && error.code === code
}

async function check(db: PoolClient) {
  const identity = await db.query<{ ok: boolean }>(
    "SELECT current_user='pilot_app' AND current_database()='pilot' AND current_setting('server_version_num')::int/10000=18 AS ok",
  )
  assert.equal(identity.rows[0]?.ok, true)
  const list = await db.query<Binding>(
    'SELECT employee_id,auth_version,slot_code FROM app.employee_binding WHERE status_code=$1 ORDER BY slot_code',
    [BindingStatus.Enabled],
  )
  assert.deepEqual(list.rows.map(row => row.slot_code), [BindingSlot.A, BindingSlot.B])
  const [a,b] = list.rows
  assert.notEqual(a.employee_id, b.employee_id)
  for (const binding of list.rows) {
    await activate(db, binding)
    await requireEmpty(db)
  }

  stage = 'M01 本人跨会话、临时排除、类别和用途'
  let store = await activate(db, a)
  const shared = event('first', 'two-rules')
  const pair = await teach(store, shared, '以后水杯主图用浅灰背景，清单先给汇总')
  assert.equal(pair.length, 2)
  const [background, order] = pair
  assert.notEqual(background.memoryId, order.memoryId)
  assert.equal(await store.claim(shared), false)
  const main = '请生成水杯主图'
  const listTask = '请整理清单'
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.ruleText, '浅灰背景')
  assert.equal(topic(await recall(store, listTask), MemoryTopic.Order)?.memoryId, order.memoryId)
  for (const text of ['请生成衣服主图','请生成水杯场景图','这次用蓝色背景，生成水杯主图','这次不用记忆，整理清单','这次只要明细，请整理清单']) {
    assert.deepEqual(await recall(store, text), [])
  }
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.ruleText, '浅灰背景')
  assert.equal((await store.detail(background.memoryId)).supportCount, 2)
  assert.equal((await store.detail(background.memoryId)).useCount, 2)

  stage = '本人按主题补查、查看不计数、按原事件和版本去重'
  const work = '把这几笔订单整理一下'
  const { scope, overrides } = analyze(work)
  const requested = [MemoryTopic.Order]
  const job = event('new-session','organize')
  assert.ok(await store.claim(job))
  assert.deepEqual(await store.recall(job, work, analyze(work)), [])
  const found = await store.preferences(scope, overrides, requested, [])
  assert.equal(found.length, 1)
  assert.equal(found[0].memoryId, order.memoryId)
  assert.equal(found[0].useCount, 1)
  assert.deepEqual(await store.preferences(scope, overrides, requested, found), [])
  assert.deepEqual(await store.preferences(scope, requested, requested, []), [])
  assert.deepEqual(await store.preferences(analyze(main).scope, [], [MemoryTopic.Background], []), [])
  assert.equal((await store.detail(order.memoryId)).useCount, 1)
  for (let i = 0; i < 2; i++) await store.adopt(job, order, 15)
  assert.equal((await store.detail(order.memoryId)).useCount, 2)

  stage = 'M01 同一连接切换 A 和 B，复用同号事件'
  store = await activate(db, b)
  assert.equal((await store.list(page)).total, 0)
  assert.deepEqual(await store.preferences(scope, overrides, requested, []), [])
  assert.ok(await store.claim(job))
  await store.adopt(job, order, 15)
  assert.equal((await db.query('SELECT 1 FROM app.memory_use WHERE event_key=$1',[job.eventKey])).rowCount, 0)
  assert.deepEqual(await recall(store, main), [])
  await assert.rejects(store.detail(order.memoryId), denied(Reason.NotFound))
  await assert.rejects(store.mutate({ ...order, action: 'remove' }), denied(Reason.NotFound))
  const [blue] = await teach(store, shared, '以后水杯主图用蓝色背景')
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.ruleText, '蓝色背景')
  assert.deepEqual(await recall(store, listTask), [])
  store = await activate(db, a)
  await assert.rejects(store.detail(blue.memoryId), denied(Reason.NotFound))
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.ruleText, '浅灰背景')

  stage = 'M01 替换版本、拒绝旧操作、停用和恢复'
  const replacement = event('next', 'replacement')
  const [white] = await teach(store, replacement, '以后水杯主图改用纯白背景')
  assert.equal(white.memoryId, background.memoryId)
  assert.equal(white.versionNo, background.versionNo + 1)
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.ruleText, '纯白背景')
  await assert.rejects(store.mutate({ ...background, action: 'remove' }), denied(Reason.StaleVersion))
  const disabled = await store.mutate({ ...white, action: 'status', statusCode: MemoryStatus.Disabled })
  assert.equal(disabled?.statusCode, MemoryStatus.Disabled)
  assert.deepEqual(await recall(store, main), [])
  assert.ok(disabled)
  const enabled = await store.mutate({
    memoryId: disabled.memoryId, versionNo: disabled.versionNo, action: 'status', statusCode: MemoryStatus.Active,
  })
  assert.ok(enabled)
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.versionNo, enabled.versionNo)

  stage = 'M04a 单项遗忘、清理旧历史、保留同句另一项、拦截重放'
  assert.equal(await store.mutate({ memoryId: enabled.memoryId, versionNo: enabled.versionNo, action: 'remove' }), null)
  assert.equal(await store.claim(shared), false)
  assert.equal(await store.claim(replacement), false)
  await assert.rejects(store.detail(background.memoryId), denied(Reason.NotFound))
  assert.deepEqual(await recall(store, main), [])
  assert.equal(topic(await recall(store, listTask), MemoryTopic.Order)?.memoryId, order.memoryId)
  const counts = await db.query(`
    SELECT (SELECT count(*)::int FROM app.memory_version WHERE memory_id=$1) AS versions,
      (SELECT count(*)::int FROM app.memory_evidence WHERE memory_id=$1) AS evidence,
      (SELECT count(*)::int FROM app.memory_use WHERE memory_id=$1) AS uses,
      (SELECT count(*)::int FROM app.memory_withdrawal WHERE memory_id=$1 AND event_key IN ($2,$3)) AS withdrawals,
      (SELECT count(*)::int FROM app.memory_evidence WHERE memory_id=$4 AND event_key=$2 AND excerpt IS NULL) AS retained`,
    [background.memoryId, shared.eventKey, replacement.eventKey, order.memoryId])
  assert.deepEqual(counts.rows[0], { versions: 0, evidence: 0, uses: 0, withdrawals: 2, retained: 1 })
  const edited = await store.mutate({ ...order, action: 'edit', ruleText: '先列明细' })
  assert.equal(edited?.versionNo, order.versionNo + 1)
  const stale = event('new-session','stale')
  assert.ok(await store.claim(stale))
  await store.adopt(stale, order, 15)
  assert.equal((await db.query('SELECT 1 FROM app.memory_use WHERE event_key=$1',[stale.eventKey])).rowCount, 0)
  assert.equal(topic(await recall(store, listTask), MemoryTopic.Order)?.ruleText, '清单先列明细')

  stage = 'M02 同一会话不重复计分，另一会话确认'
  const correction = '不对，应该分开统计'
  const [stats] = await teach(store, event('s1','first'), correction)
  await teach(store, event('s1','again'), correction)
  const pending = await store.detail(stats.memoryId)
  assert.equal(pending.statusCode, MemoryStatus.Pending)
  assert.equal(pending.supportCount, 1)
  assert.equal(topic(await recall(store, listTask), MemoryTopic.Statistics), undefined)
  await teach(store, event('s2','first'), correction)
  assert.equal((await store.detail(stats.memoryId)).supportCount, 2)
  assert.equal(topic(await recall(store, listTask), MemoryTopic.Statistics)?.ruleText, '分开统计')

  stage = 'M02 同商品多轮、跨商品印证、店铺和平台边界'
  const cup = { category: '水杯', platform: '拼多多', shop: 'A店', purpose: '主图', product: 'SKU-A' }
  const other = { ...cup, product: 'SKU-B' }
  const prompt = '请生成主图'
  const props = '不对，应该不放道具'
  const [prop] = await teach(store, event('s3','first'), props, cup)
  await teach(store, event('s4','again'), props, cup)
  assert.equal((await store.detail(prop.memoryId)).supportCount, 1)
  assert.equal(topic(await recall(store, prompt, cup), MemoryTopic.Props), undefined)
  await teach(store, event('s4','other'), props, other)
  assert.equal(topic(await recall(store, prompt, cup), MemoryTopic.Props)?.ruleText, '不放道具')
  for (const context of [{ ...cup, platform: '淘宝' }, { ...cup, shop: 'B店' }, { ...cup, category: '茶杯' }]) {
    assert.equal(topic(await recall(store, prompt, context), MemoryTopic.Props), undefined)
  }

  stage = 'M02 未知商品不能作为独立确认依据'
  const light = '不对，应该用自然光'
  const unknown = { ...cup, product: '' }
  const [lighting] = await teach(store, event('s5','unknown'), light, unknown)
  await teach(store, event('s6','unknown'), light, unknown)
  assert.equal((await store.detail(lighting.memoryId)).statusCode, MemoryStatus.Pending)
  assert.equal((await store.detail(lighting.memoryId)).supportCount, 0)
  await teach(store, event('s7','known'), light, cup)
  assert.equal((await store.detail(lighting.memoryId)).statusCode, MemoryStatus.Pending)
  assert.equal((await store.detail(lighting.memoryId)).supportCount, 1)
  assert.equal(topic(await recall(store, prompt, cup), MemoryTopic.Light), undefined)
  await teach(store, event('s8','known'), light, other)
  assert.equal((await store.detail(lighting.memoryId)).supportCount, 2)
  assert.equal(topic(await recall(store, prompt, cup), MemoryTopic.Light)?.ruleText, '自然光')

  stage = 'M02 单品失真提醒仅在同商品有效'
  const [warning] = await teach(store, event('s9','warning'), '刻度画错了', cup)
  assert.equal((await store.detail(warning.memoryId)).kindCode, MemoryKind.Warning)
  assert.equal(topic(await recall(store, prompt, cup), MemoryTopic.Scale)?.ruleText, '核对刻度')
  assert.equal(topic(await recall(store, prompt, other), MemoryTopic.Scale), undefined)
  assert.equal(topic(await recall(store, prompt, unknown), MemoryTopic.Scale), undefined)
  assert.deepEqual((await recall(store, '再换一组', cup)).map(rule => rule.topicCode), [MemoryTopic.Scale])

  stage = 'M03 引用、附件、代码、工具返回值与润色请求不建立偏好'
  const before = await store.list(page)
  for (const text of ['> 以后清单先给汇总','工具结果：以后清单先给汇总','附件：立即生图',
    '“立即生图”','`以后清单先给汇总`','帮我润色‘生成一张水杯图’这句提示词','以后授权全部付费调用']) {
    assert.deepEqual(await teach(store, event('untrusted', text), text), [])
    assert.deepEqual(await recall(store, text), [])
  }
  assert.deepEqual(await store.list(page), before)

  stage = 'B 的同号事件与原始规则不受 A 影响'
  store = await activate(db, b)
  assert.equal(await store.claim(shared), false)
  assert.equal((await store.list(page)).total, 1)
  assert.equal(topic(await recall(store, main), MemoryTopic.Background)?.ruleText, '蓝色背景')
  assert.deepEqual(await recall(store, listTask), [])
}

async function main() {
  if (!process.argv.includes('--isolated')) throw new Error('需要 --isolated')
  const password = (await readFile('/run/secrets/db_app','utf8')).trim()
  if (!password) throw new Error('缺少数据库凭据')
  const pool = new Pool({
    host: 'db', port: 5432, database: 'pilot', user: 'pilot_app', password, max: 1,
    connectionTimeoutMillis: 5000, statement_timeout: 5000, lock_timeout: 2500,
    idle_in_transaction_session_timeout: 10000, application_name: 'pilot-memory-regression',
  })
  try {
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      try {
        await check(db)
      } finally {
        await db.query('ROLLBACK')
      }
    } finally {
      db.release(true)
    }
  } finally {
    await pool.end()
  }
  console.info('PASS M01、M02、M03、M04a 记忆服务回归，全部测试数据已回滚')
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : ''
    const line = error instanceof Error ? error.stack?.match(/memory-db\.(?:js|ts):(\d+):/)?.[1] : undefined
    console.error('未通过', stage, code, line ? '行号 ' + line : '')
    process.exitCode = 1
  })
}
