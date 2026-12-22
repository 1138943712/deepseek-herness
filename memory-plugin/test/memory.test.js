import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MemoryEngine } from '../src/engine.js'
import { parse } from '../src/extract.js'
import { gate } from '../src/gate.js'
import { select } from '../src/recall.js'
import { MemoryStore } from '../src/store.js'

const DAY = 86_400_000
const RULE = '商品图清单把未知归属图片和缺图 SKU 分开统计'
const item = (extra = {}) => ({
  action: 'add', target: null, title: '分开统计', rule: RULE, scene: '整理商品图清单', keywords: ['商品图', '缺图', '清单'],
  kind: 'procedure', global: false, strength: 'explicit', quote: '以后清单要分开统计', ...extra,
})

function setup() {
  let now = Date.parse('2026-01-01')
  const store = new MemoryStore(':memory:', { clock: () => now })
  const replies = []
  const inputs = []
  const engine = new MemoryEngine(store, async (_system, input) => {
    inputs.push(input)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return JSON.stringify({ items: reply ?? [] })
  })
  let n = 0
  const say = async (session, text, items, recalled = []) => {
    replies.push(items)
    engine.capture({ event: `e${++n}`, session, text, recalled, route: {} })
    await engine.drain()
  }
  return { store, engine, say, inputs, replies, wait: ms => { now += ms } }
}

test('敏感句整句去掉，其余内容保留', () => {
  const result = gate('张三的电话是 13812345678。以后清单要分开统计。底价 12.5 元。文件在 D:\\资料\\a.xlsx')
  assert.equal(result.text, '以后清单要分开统计。')
  assert.deepEqual(result.reasons.sort(), ['commercial', 'path', 'phone'])
  assert.equal(gate('蓝海贸易要先发货', { blockedTerms: ['蓝海贸易'] }).pass, false)
  for (const text of ['api_key: abc123', 'sk-abcdefghijkl', 'a@b.com', '好的', '谢谢！', '```\n以后都这样\n```', '长'.repeat(2001)]) assert.equal(gate(text).pass, false, text)
})

test('提取结果必须引用员工原话，长期性由原话判断', () => {
  const run = (raw, text) => parse(JSON.stringify({ items: [item(raw)] }), { text, memories: [] })
  assert.deepEqual(run({ quote: '以后都删除' }, '清单要分开统计').rejected, ['quote_not_found'])
  assert.equal(run({ quote: '清单要分开统计' }, '清单要分开统计').items[0].strength, 'implied')
  assert.deepEqual(run({ quote: '这次分开统计' }, '这次分开统计').rejected, ['one_off'])
  assert.deepEqual(run({ quote: '以后分开统计', rule: '联系 13812345678' }, '以后分开统计').rejected, ['sensitive_output'])
  assert.deepEqual(run({ action: 'replace', target: 'mx', quote: '以后分开统计' }, '以后分开统计').rejected, ['unknown_target'])
})

test('明确要求立即生效，新会话可召回，无关任务不召回', async () => {
  const { store, engine, say } = setup()
  await say('s1', '以后清单要分开统计', [item()])
  assert.equal(engine.recall('帮我整理这批水杯的商品图清单')[0].rule, RULE)
  assert.equal(engine.recall('写一封请假邮件').length, 0)
  assert.equal(store.pending().length, 0)
})

test('单次纠正先观察，同会话重复不算，另一会话再次出现才生效', async () => {
  const { store, engine, say } = setup()
  await say('s1', '不对，清单要分开统计', [item({ quote: '清单要分开统计' })])
  const [memory] = store.list('candidate')
  assert.equal(engine.recall('整理商品图清单').length, 0)
  const confirm = { action: 'confirm', target: memory.id, strength: 'implied', quote: '清单要分开统计' }
  await say('s1', '清单要分开统计', [confirm])
  assert.equal(store.get(memory.id).status, 'candidate')
  await say('s2', '清单要分开统计', [confirm])
  assert.equal(store.get(memory.id).status, 'active')
})

test('明确改规则后只召回新版，会话内旧版被声明失效', async () => {
  const { store, engine, say } = setup()
  await say('s1', '以后清单要分开统计', [item()])
  const [old] = store.list('active')
  const injected = new Set()
  assert.match(engine.inject(engine.recall('商品图清单'), injected), new RegExp(old.id))
  assert.equal(engine.inject(engine.recall('商品图清单'), injected), undefined)
  await say('s2', '以后清单合并统计', [item({ action: 'replace', target: old.id, rule: '商品图清单合并统计', quote: '以后清单合并统计' })])
  const [current] = engine.recall('商品图清单')
  assert.equal(current.version, 2)
  assert.equal(store.get(old.id).status, 'superseded')
  assert.match(engine.inject([current], injected), new RegExp(`已失效，不要再使用：${old.id}`))
})

test('误导性的记忆停用；没照做的记忆不降权并计入重复犯错', async () => {
  const { store, engine, say } = setup()
  await say('s1', '以后清单要分开统计', [item()])
  const [memory] = store.list('active')
  await say('s2', '这次又没有分开统计', [{ action: 'violated', target: memory.id, strength: 'once', quote: '这次又没有分开统计' }], [memory.id])
  assert.equal(store.get(memory.id).status, 'active')
  assert.deepEqual(store.stats().last7Days, { recalledTurns: 1, repeatedMistakes: 1 })
  await say('s3', '以后不要再用这条规则', [{ action: 'harmful', target: memory.id, strength: 'explicit', quote: '以后不要再用这条规则' }])
  assert.equal(store.get(memory.id).status, 'dormant')
  assert.equal(engine.recall('商品图清单').length, 0)
})

test('使用次数不提高可信度，闲置降权，待观察 30 天后清除', async () => {
  const { store, engine, say, wait } = setup()
  await say('s1', '以后清单要分开统计', [item()])
  const { support } = store.list('active')[0]
  for (let i = 0; i < 5; i++) engine.recall('商品图清单')
  assert.equal(store.list('active')[0].support, support)
  await say('s1', '表格用蓝色', [item({ rule: '表格用蓝色', strength: 'implied', quote: '表格用蓝色' })])
  wait(31 * DAY)
  await engine.drain()
  assert.equal(store.list('candidate').length, 0)
  assert.equal(store.list('active').length, 1)
})

test('同一事件重放不重复计数，失败最多重试三次且清掉原文', async () => {
  const { store, engine, replies } = setup()
  const event = { event: 'same', session: 's1', text: '以后清单要分开统计', route: {} }
  replies.push(new Error('断网'), [item()])
  assert.equal(engine.capture(event), true)
  await engine.drain()
  assert.equal(store.pending()[0].attempts, 1)
  await engine.drain()
  assert.equal(store.list('active').length, 1)
  assert.equal(engine.capture(event), false)
  engine.capture({ ...event, event: 'bad' })
  for (let i = 0; i < 3; i++) { replies.push(new Error('断网')); await engine.drain() }
  const row = store.db.prepare("SELECT state, payload FROM jobs WHERE event = 'bad'").get()
  assert.deepEqual({ ...row }, { state: 'failed', payload: null })
})

test('未通过筛选的内容不调用模型，也不落库', async () => {
  const { store, engine, inputs } = setup()
  engine.capture({ event: 'x', session: 's1', text: '客户电话 13812345678', route: {} })
  engine.capture({ event: 'y', session: 's1', text: '以后分开统计', assistant: '已发给 13900001111。清单合并了。', route: {} })
  await engine.drain()
  assert.equal(inputs.length, 1)
  assert.doesNotMatch(inputs[0], /139/)
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM jobs').all()), /13812345678/)
})

test('遗忘会删除全部版本和依据原话', async () => {
  const { store, say } = setup()
  await say('s1', '以后清单要分开统计', [item()])
  const [old] = store.list('active')
  await say('s2', '以后合并统计', [item({ action: 'replace', target: old.id, rule: '合并统计', quote: '以后合并统计' })])
  assert.equal(store.forget(store.list('active')[0].id), 2)
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM evidence').get().n, 0)
})

test('召回有条数和长度上限', () => {
  const memories = Array.from({ length: 30 }, (_, i) => ({ ...item(), id: `m${i}`, support: 2, against: 0, confirmedAt: 0 }))
  assert.equal(select('商品图清单', memories, { now: 0, maxItems: 6, maxChars: 1200 }).length, 6)
  assert.ok(select('商品图清单', memories, { now: 0, maxItems: 20, maxChars: 200 }).length < 6)
})
