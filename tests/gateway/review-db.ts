/**
 * 仅在空白、可销毁的 PostgreSQL 18 测试集群执行。覆盖真实多事务提交、
 * 租约接管及删除期间的竞态。使用合成输入和进程内回调，不读取模型凭据。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { changeMemory } from '../../apps/gateway/memory-api.ts'
import { queueReview, runReview } from '../../apps/gateway/memory-review.ts'
import { digest, memoryStore, type EventKey } from '../../apps/gateway/memory-store.ts'
import { createStore, type Binding, type Store } from '../../apps/gateway/store.ts'
import { BindingSlot } from '../../packages/contracts/enums.ts'
import { MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { analyze, type Candidate } from '../../packages/contracts/memory-rules.ts'
import { ReviewStatus as State } from '../../packages/contracts/review-codes.ts'

type Review = NonNullable<Parameters<typeof runReview>[3]>
type Account = { store: Store, binding: Binding }
let stage = '隔离环境检查'

function fixture(id: string): EventKey {
  return { eventKey: digest('test-review', id), sessionKey: digest('test-review-session', id) }
}

async function requireEmpty(store: Store): Promise<Account> {
  const binding = await store.current()
  assert.ok(binding)
  await store.transaction(binding, async db => {
    const { rows } = await db.query(`
      SELECT current_user='pilot_app' AND current_database()='pilot'
        AND current_setting('server_version_num')::int/10000=18 AS isolated,
        EXISTS (SELECT 1 FROM app.memory_event) OR EXISTS (SELECT 1 FROM app.memory_version)
        OR EXISTS (SELECT 1 FROM app.memory_evidence) OR EXISTS (SELECT 1 FROM app.memory_use)
        OR EXISTS (SELECT 1 FROM app.memory_withdrawal) OR EXISTS (SELECT 1 FROM app.memory_review)
        OR EXISTS (SELECT 1 FROM app.memory_usage) AS occupied`)
    assert.deepEqual(rows, [{ isolated: true, occupied: false }])
  })
  return { store, binding }
}

async function enqueue({ store, binding }: Account, event: EventKey, text: string) {
  const { candidates } = analyze(text)
  assert.ok(candidates.length)
  return store.transaction(binding, async db => {
    const memory = memoryStore(db, binding.employeeId, randomUUID())
    await memory.lock()
    if (!await memory.claim(event)) return false
    await queueReview(db, binding, event, candidates)
    return true
  })
}

// 回调为必传参数，密钥始终传空。测试没有接入真实模型的分支。
function run({ store, binding }: Account, callback: Review) {
  return runReview(store, binding, '', callback)
}

const unexpected: Review = async () => assert.fail('不应发生额外的复核调用')
function accepted(items: Candidate[], inputTokens: number, outputTokens: number) {
  return { accepted: items, inputTokens, outputTokens, retryable: false }
}

async function job({ store, binding }: Account, event: EventKey) {
  return store.transaction(binding, async db => {
    const { rows } = await db.query(`
      SELECT status_code, attempts, payload IS NULL AS cleared, lease_until IS NULL AS released,
        jsonb_array_length(payload) AS remaining FROM app.memory_review WHERE event_key=$1`, [event.eventKey])
    return rows[0]
  })
}

async function usage({ store, binding }: Account, event: EventKey) {
  return store.transaction(binding, async db => {
    const { rows } = await db.query(`
      SELECT attempt_no, input_tokens, output_tokens, cost FROM app.memory_usage
      WHERE event_key=$1 ORDER BY attempt_no`, [event.eventKey])
    return rows
  })
}

async function rules({ store, binding }: Account) {
  return store.transaction(binding, async db => {
    const memory = memoryStore(db, binding.employeeId, randomUUID())
    return (await memory.list({ pageNum: 1, pageSize: 100 })).list
  })
}

async function terminal(account: Account, event: EventKey, state: number, attempts: number) {
  assert.deepEqual(await job(account, event), {
    status_code: state, attempts, cleared: true, released: true, remaining: null,
  })
  assert.equal((await usage(account, event)).length, attempts)
  assert.equal(await run(account, unexpected), false)
}

async function failure(a: Account, b: Account) {
  stage = '可重试失败最多三次，清空候选并保留用量占位'
  const event = fixture('failure')
  const text = '以后回答都用中文'
  assert.equal(await enqueue(a, event, text), true)
  assert.equal(await run(b, unexpected), false)
  let calls = 0
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal(await run(a, async (_, items) => {
      calls++
      assert.equal(items.length, 1)
      assert.equal((await usage(a, event)).length, attempt)
      return { accepted: null, inputTokens: null, outputTokens: null, retryable: true }
    }), true)
    if (attempt < 3) assert.deepEqual(await job(a, event), {
      status_code: State.Pending, attempts: attempt, cleared: false, released: true, remaining: 1,
    })
  }
  await terminal(a, event, State.Failed, 3)
  assert.equal(calls, 3)
  assert.equal(await enqueue(a, event, text), false)
  assert.deepEqual(await usage(a, event), [1, 2, 3].map(attempt_no => ({
    attempt_no, input_tokens: null, output_tokens: null, cost: null,
  })))
  assert.deepEqual(await rules(a), [])
  assert.equal(await job(b, event), undefined)
  assert.deepEqual(await usage(b, event), [])
}

async function takeover(a: Account) {
  stage = '租约过期后新执行者完成，早期结果只能补自己的用量'
  const event = fixture('takeover')
  const text = '以后回答都用中文，简短回答'
  assert.equal(await enqueue(a, event, text), true)
  assert.equal(await run(a, async (_, first) => {
    assert.equal(first.length, 2)
    assert.equal(await run(a, unexpected), false)
    await a.store.transaction(a.binding, async db => {
      const expired = await db.query(`
        UPDATE app.memory_review SET lease_until=clock_timestamp()-interval '1 second'
        WHERE employee_id=$1 AND event_key=$2 AND attempts=1 AND status_code=$3`,
        [a.binding.employeeId, event.eventKey, State.Running])
      assert.equal(expired.rowCount, 1)
    })
    assert.equal(await run(a, async (_, current) => {
      const language = current.filter(item => item.topicCode === MemoryTopic.Language)
      assert.equal(language.length, 1)
      return accepted(language, 21, 4)
    }), true)
    // 第一次只通过了另一个项目。其迟到回执若覆盖新结果，将错误写入回答长短。
    return accepted(first.filter(item => item.topicCode === MemoryTopic.Length), 11, 2)
  }), true)
  await terminal(a, event, State.Done, 2)
  assert.deepEqual((await rules(a)).map(rule => rule.topicCode), [MemoryTopic.Language])
  assert.deepEqual(await usage(a, event), [
    { attempt_no: 1, input_tokens: 11, output_tokens: 2, cost: null },
    { attempt_no: 2, input_tokens: 21, output_tokens: 4, cost: null },
  ])
  assert.equal(await enqueue(a, event, text), false)
}

async function forget(a: Account, b: Account) {
  stage = '整理完成后重复登记不新增证据或用量'
  const original = fixture('original')
  const text = '以后水杯主图用浅灰背景'
  assert.equal(await enqueue(a, original, text), true)
  assert.equal(await run(a, async (_, items) => accepted(items, 8, 1)), true)
  assert.equal(await enqueue(a, original, text), false)
  await terminal(a, original, State.Done, 1)
  const background = (await rules(a)).find(rule => rule.topicCode === MemoryTopic.Background)
  assert.ok(background)
  assert.equal(background.versionNo, 1)

  stage = '删除与迟到复核交错，只撤回同场景背景并保留清单偏好'
  const late = fixture('late')
  const combined = '以后水杯主图用蓝色背景，清单先给汇总'
  assert.equal(await enqueue(a, late, combined), true)
  assert.equal(await run(a, async (_, items) => {
    assert.equal(items.length, 2)
    await a.store.transaction(a.binding, async db => {
      const request = randomUUID()
      await memoryStore(db, a.binding.employeeId, request).lock()
      // 使用管理入口实际调用的 changeMemory，它会先调用 cancelOlder，再删除所有历史版本。
      await changeMemory(db, a.binding.employeeId, request, {
        action: 'remove', memoryId: background.memoryId, versionNo: background.versionNo,
      })
    })
    assert.deepEqual(await job(a, late), {
      status_code: State.Running, attempts: 1, cleared: false, released: false, remaining: 1,
    })
    return accepted(items, 16, 3)
  }), true)
  await terminal(a, late, State.Done, 1)
  assert.equal(await enqueue(a, late, combined), false)
  assert.equal(await enqueue(a, original, text), false)
  const after = await rules(a)
  assert.equal(after.length, 2)
  assert.ok(after.some(item => item.topicCode === MemoryTopic.Order))
  assert.ok(!after.some(item => item.topicCode === MemoryTopic.Background))
  await a.store.transaction(a.binding, async db => {
    const { rows } = await db.query(`
      SELECT (SELECT count(*)::int FROM app.memory_withdrawal WHERE memory_id=$1 AND event_key=$2) AS withdrawn,
        (SELECT count(*)::int FROM app.memory_evidence WHERE memory_id=$1) AS old_count,
        (SELECT count(*)::int FROM app.memory_evidence WHERE event_key=$3) AS retained`,
      [background.memoryId, original.eventKey, late.eventKey])
    assert.deepEqual(rows, [{ withdrawn: 1, old_count: 0, retained: 1 }])
  })

  stage = '跨账号不可见，B 可独立消费同号事件且不改变 A 的结果'
  assert.deepEqual(await rules(b), [])
  assert.equal(await job(b, late), undefined)
  assert.deepEqual(await usage(b, late), [])
  assert.equal(await enqueue(b, late, text), true)
  assert.equal(await run(b, async (_, items) => accepted(items, 5, 1)), true)
  await terminal(b, late, State.Done, 1)
  assert.deepEqual((await rules(b)).map(rule => rule.ruleText), ['浅灰背景'])
  assert.deepEqual(await rules(a), after)
  assert.deepEqual(await usage(a, late), [{ attempt_no: 1, input_tokens: 16, output_tokens: 3, cost: null }])
  assert.deepEqual(await usage(b, late), [{ attempt_no: 1, input_tokens: 5, output_tokens: 1, cost: null }])
}

async function main() {
  if (!process.argv.includes('--isolated')) throw new Error('需要 --isolated')
  const first = createStore(BindingSlot.A)
  try {
    const second = createStore(BindingSlot.B)
    try {
      const a = await requireEmpty(first)
      const b = await requireEmpty(second)
      assert.notEqual(a.binding.employeeId, b.binding.employeeId)
      await failure(a,b)
      await takeover(a)
      await forget(a,b)
    } finally {
      await second.close()
    }
  } finally {
    await first.close()
  }
  console.info('PASS 整理重试、租约接管、单项撤回、跨员工隔离、回执去重及用量。合成记录仅留在临时测试库。')
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : ''
    const line = error instanceof Error ? error.stack?.match(/review-db\.(?:js|ts):(\d+):/)?.[1] : undefined
    console.error('未通过', stage, code, line ? '行号 ' + line : '')
    process.exitCode = 1
  })
}
