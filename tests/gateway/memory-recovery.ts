/** 由 scripts/test-memory-recovery.sh 在无外网的临时集群分步运行。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { find, image } from '../../apps/gateway/assets.ts'
import { registerImage } from '../../apps/gateway/image-api.ts'
import { buildImage, imageScope, sha256 } from '../../apps/gateway/image-builder.ts'
import { runNext } from '../../apps/gateway/image-runner.ts'
import { changeMemory } from '../../apps/gateway/memory-api.ts'
import { queueReview, runReview } from '../../apps/gateway/memory-review.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, type Store, type Binding } from '../../apps/gateway/store.ts'
import { BindingSlot } from '../../packages/contracts/enums.ts'
import { ImageInputType, ImageMode, type ImageInput } from '../../packages/contracts/image.ts'
import { MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'
import { ReviewStatus } from '../../packages/contracts/review-codes.ts'

const pair = '以后水杯主图用浅灰背景，清单先给汇总'
const root = '/opt/private-assets'
const event = (id: string) => ({ sessionKey: digest('chat', id), eventKey: digest('chat', id, id) })
const page = { pageNum: 1, pageSize: 100 }
const requestImage = (id: string): ImageInput => ({
  sessionId: id, sourceMessageId: id, outputIndex: 1, inputTypeCode: ImageInputType.Text,
  instruction: '生成一张白色水杯主图', referenceAssetIds: [],
})
type Account = { store: Store, who: Binding }

async function account(store: Store): Promise<Account> {
  const who = await store.current()
  assert.ok(who)
  await store.transaction(who, async db => {
    const result = await db.query("SELECT current_setting('pilot.memory_drill',true)='isolated' " +
      "AND current_database()='pilot' AND current_user='pilot_app' AS isolated")
    assert.equal(result.rows[0].isolated, true)
  })
  return { store, who }
}

async function learn({ store, who }: Account, id: string, text: string) {
  return store.transaction(who, async db => {
    const m = memoryStore(db, who.employeeId, randomUUID())
    await m.lock()
    assert.equal(await m.claim(event(id)), true)
    const refs = []
    for (const rule of analyze(text).candidates) refs.push(await m.learn(event(id), rule))
    return refs
  })
}

async function prepare(a: Account, b: Account) {
  const [background, order] = await learn(a, 'same', pair)
  assert.ok(background && order)
  assert.equal((await learn(b, 'same', '以后水杯主图用蓝色背景')).length, 1)
  assert.equal((await learn(a, 'language', '以后回答都用中文')).length, 1)
  await a.store.transaction(a.who, async db => {
    const request = randomUUID()
    const m = memoryStore(db, a.who.employeeId, request)
    await m.lock()
    const edited = await changeMemory(db, a.who.employeeId, request,
      { action: 'edit', ...background, ruleText: '纯白背景' })
    assert.equal(edited?.versionNo, 2)
    assert.ok(await m.claim(event('image')))
    const registered = await registerImage(db, a.who, requestImage('image'), { mode: ImageMode.Mock }, true)
    assert.ok(registered.created)
    assert.ok(await m.claim(event('late')))
    await queueReview(db, a.who, event('late'), analyze('以后水杯主图用浅灰背景').candidates)
  })
  assert.ok(await runNext(a.store))
  assert.ok(await runNext(a.store))
  // 记录已发出复核的尝试后中断，旧快照中仍有候选、租约与一条用量占位。
  const disconnect = new Error('模拟中断')
  await assert.rejects(runReview(a.store, a.who, '', async () => { throw disconnect }), disconnect)
  await checkImage(a,b)
}

async function withdraw({ store, who }: Account) {
  // 快照后的新依据必须一并登记防重键。新依据随后也会被遗忘。
  const [ref] = await learn({ store, who }, 'after', '以后水杯主图用纯白背景')
  await store.transaction(who, async db => {
    const request = randomUUID()
    const m = memoryStore(db, who.employeeId, request)
    await m.lock()
    const language = (await m.list(page)).list.find(r => r.topicCode === MemoryTopic.Language)
    assert.ok(language)
    await changeMemory(db, who.employeeId, request, { action: 'remove', ...ref })
    await changeMemory(db, who.employeeId, request, { action: 'status', memoryId: language.memoryId,
      versionNo: language.versionNo, statusCode: MemoryStatus.Disabled })
  })
}

async function checkImage(a: Account, b: Account) {
  const file = await a.store.transaction(a.who, async db => {
    const { rows } = await db.query(`SELECT t.output_asset_id, a.memory_refs
      FROM app.image_task t JOIN app.image_attempt a USING(employee_id,task_id)
      WHERE t.employee_id=$1 AND t.execution_mode_code=10 AND t.stage_code=50 AND t.result_code=10`,
      [a.who.employeeId])
    assert.equal(rows.length, 1)
    assert.equal(rows[0].memory_refs.length, 1)
    assert.equal(rows[0].memory_refs[0].versionNo, 2)
    return find(db, a.who.employeeId, 'asset_id', rows[0].output_asset_id)
  })
  assert.equal(sha256(await image(root, file, 'download')), file.sha256)
  await b.store.transaction(b.who, async db => {
    assert.equal((await db.query('SELECT 1 FROM app.asset WHERE public_id=$1', [file.publicId])).rowCount, 0)
  })
}

// 只构造下一次请求，检查删除和停用确实作用到最终参数。绝不发送。
async function nextImage({ store, who }: Account, background?: string) {
  await store.transaction(who, async db => {
    const m = memoryStore(db, who.employeeId, randomUUID())
    await m.lock()
    const id = randomUUID()
    const input = requestImage(id)
    assert.ok(await m.claim(event(id)))
    const rules = await m.recall(event(id), input.instruction, imageScope(input.instruction), true)
    const plan = buildImage(input, rules)
    assert.equal(plan.refs.length, background ? 1 : 0)
    if (background) assert.ok(plan.request.prompt.includes(background))
    else assert.doesNotMatch(plan.request.prompt, /浅灰背景|纯白背景|蓝色背景/u)
  })
}

async function verify(a: Account, b: Account) {
  const { store, who } = a
  await store.transaction(who, async db => {
    const m = memoryStore(db, who.employeeId, randomUUID())
    await m.lock()
    for (const id of ['same','after','late']) assert.equal(await m.claim(event(id)), false)
    const { list } = await m.list(page)
    assert.deepEqual(list.map(rule => [rule.ruleText, rule.supportCount]), [['清单先给汇总', 2]])
    const snapshot = await db.query(`SELECT
      (SELECT count(*)::int FROM app.memory_version WHERE topic_code=110) AS backgrounds,
      (SELECT count(*)::int FROM app.memory_withdrawal) AS withdrawals,
      (SELECT count(*)::int FROM app.memory_evidence WHERE event_key=$1 AND excerpt IS NULL) AS retained,
      (SELECT count(*)::int FROM app.memory_use) AS uses,
      (SELECT count(*)::int FROM app.memory_usage) AS charges,
      (SELECT count(*)::int FROM app.memory_review WHERE payload IS NULL
         AND lease_until IS NULL AND status_code=$2) AS cancelled`, [event('same').eventKey, ReviewStatus.Cancelled])
    assert.deepEqual(snapshot.rows[0], { backgrounds: 0, withdrawals: 2, retained: 1, uses: 0, charges: 1, cancelled: 1 })
    const text = '整理清单，生成水杯主图'
    assert.ok(await m.claim(event('verify')))
    const recalled = await m.recall(event('verify'), text, analyze(text))
    assert.deepEqual(recalled.map(rule => rule.ruleText), ['清单先给汇总'])
  })
  assert.equal(await runReview(store, who, '', async () => assert.fail('旧任务不得恢复外发')), false)
  await checkImage(a,b)
  await nextImage(a)
  await nextImage(b, '蓝色背景')
  const [fresh] = await learn(a, 'fresh', '以后水杯主图用浅灰背景')
  await nextImage(a, '浅灰背景')
  await store.transaction(who, async db => {
    const m = memoryStore(db, who.employeeId, randomUUID())
    assert.equal((await m.detail(fresh.memoryId)).statusCode, MemoryStatus.Active)
    assert.equal((await db.query('SELECT 1 FROM app.memory_withdrawal WHERE memory_id=$1', [fresh.memoryId])).rowCount, 0)
  })
  await b.store.transaction(b.who, async db => {
    const m = memoryStore(db, b.who.employeeId, randomUUID())
    assert.equal(await m.claim(event('same')), false)
    assert.deepEqual((await m.list(page)).list.map(rule => rule.ruleText), ['蓝色背景'])
    assert.equal((await db.query('SELECT 1 FROM app.memory_withdrawal')).rowCount, 0)
  })
}

async function main() {
  assert.equal(process.argv[2], '--isolated')
  const first = createStore(BindingSlot.A)
  const second = createStore(BindingSlot.B)
  try {
    const a = await account(first)
    const b = await account(second)
    assert.notEqual(a.who.employeeId, b.who.employeeId)
    switch (process.argv[3]) {
      case 'seed': return await prepare(a,b)
      case 'withdraw': return await withdraw(a)
      case 'verify': return await verify(a,b)
      default: throw Error('缺少演练步骤')
    }
  } finally { await Promise.all([first.close(),second.close()]) }
}

if (import.meta.main) main().catch((error: unknown) => {
  const line = error instanceof Error ? error.stack?.match(/memory-recovery\.ts:(\d+):/)?.[1] : undefined
  console.error('恢复演练失败', error instanceof Error ? error.name : 'unknown', line)
  process.exitCode = 1
})
