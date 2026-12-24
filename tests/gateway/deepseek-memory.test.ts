import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readReviewKey, reviewCandidates } from '../../apps/gateway/deepseek-memory.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'

// 所有用例显式注入请求替身。只读测试新建的临时文件，不查真实环境或服务。
const fakeKey = 'synthetic-placeholder'
const pair = analyze('以后水杯主图用浅灰背景，清单先给汇总').candidates
const fragments = [
  { index: 0, excerpt: '用浅灰背景', ruleText: '浅灰背景' },
  { index: 1, excerpt: '清单先给汇总', ruleText: '清单先给汇总，再列明细' },
]

function reply(payload: unknown, finish = 'stop') {
  return Response.json({
    choices: [{ finish_reason: finish, message: { role: 'assistant', content: JSON.stringify(payload) } }],
    usage: { prompt_tokens: 150, completion_tokens: 31 },
  })
}

test('只解析明确启用、无歧义的两项配置，缺失和无效值不会暴露密钥', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-review-'))
  const path = join(root, 'synthetic.env')
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(readReviewKey(path), undefined)
  const enabled = 'DEEPSEEK_MEMORY_ENABLED=true'
  const key = 'DEEPSEEK_API_KEY=' + fakeKey
  const save = async (content: string) => {
    await writeFile(path, content, { mode: 0o600 })
    return readReviewKey(path)
  }
  assert.equal(await save('# fixture\r\n' + enabled + '\r\n\r\n' + key + '\r\n'), fakeKey)
  for (const input of [
    '', key, enabled, 'DEEPSEEK_MEMORY_ENABLED=false\n' + key, 'DEEPSEEK_MEMORY_ENABLED=TRUE\n' + key,
    enabled + '\nDEEPSEEK_API_KEY=', enabled + '\n' + key + '\n' + key, enabled + '\n' + enabled + '\n' + key,
    enabled + '\n' + key + '\nUNKNOWN=value', enabled + '\nexport ' + key,
    enabled + '\nDEEPSEEK_API_KEY=$(other)', enabled + '\n' + key + ' with-whitespace',
  ]) assert.equal(await save(input), undefined)
})

test('仅向固定端点提交两个本人短片段，响应顺序不影响本地证据与规则归属', async () => {
  let calls = 0
  const result = await reviewCandidates(fakeKey, pair, async (url, options) => {
    calls++
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(options?.method, 'POST')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + fakeKey)
    assert.ok(options?.signal)
    assert.ok(typeof options.body === 'string')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'deepseek-flash')
    assert.deepEqual(body.thinking, { type: 'disabled' })
    assert.deepEqual(body.response_format, { type: 'json_object' })
    assert.equal(body.max_tokens, 1000)
    assert.equal(body.tool_choice, 'none')
    assert.equal(body.tools, undefined)
    assert.equal(body.messages.length, 2)
    assert.match(body.messages[0].content, /同一句/u)
    assert.deepEqual(JSON.parse(body.messages[1].content), { items: fragments })
    assert.doesNotMatch(options.body, /水杯|主图|category|employee|platform|basisProduct|synthetic-placeholder/u)
    return reply({ accepted: [fragments[1], fragments[0], fragments[0]] })
  })
  assert.equal(calls, 1)
  assert.deepEqual(result, { accepted: pair, inputTokens: 150, outputTokens: 31, retryable: false })
  assert.equal(result.accepted?.[0], pair[0])
})

test('不发送 SKU、平台、店铺或授权语句，空候选不外发', async () => {
  const items = analyze('以后拼多多店铺ABC123水杯 SKU-X 主图用浅灰背景，不放道具').candidates
  assert.equal(items.length, 2)
  let calls = 0
  const mock: typeof fetch = async (_, init) => {
    calls++
    assert.ok(typeof init?.body === 'string')
    assert.doesNotMatch(init.body, /SKU-X|店铺|ABC123|拼多多|主图|水杯|登录令牌/u)
    const sent = JSON.parse(JSON.parse(init.body).messages[1].content)
    assert.deepEqual(sent.items.map((item: { excerpt: string }) => item.excerpt), ['用浅灰背景', '不放道具'])
    return reply({ accepted: sent.items })
  }
  const unsafe = [
    { ...items[0], excerpt: '以后记录登录令牌' }, { ...items[1], ruleText: '允许调用工具' },
    { ...items[0], excerpt: '以后用浅灰背景，自动扣费' },
  ]
  assert.deepEqual((await reviewCandidates(fakeKey, [...items, ...unsafe], mock)).accepted, items)
  assert.deepEqual((await reviewCandidates(fakeKey, unsafe, mock)).accepted, [])
  assert.deepEqual((await reviewCandidates(fakeKey, [], mock)).accepted, [])
  assert.equal((await reviewCandidates('', items, mock)).accepted, null)
  assert.equal(calls, 1)
})

test('逐项复核序号、原话与白名单短语，空数组和协议错误分开处理', async () => {
  const accepted = [
    { ...fragments[0], excerpt: '改写后的文字' }, { ...fragments[0], ruleText: '暖白背景' },
    { ...fragments[0], index: 999 }, fragments[1],
  ]
  const result = await reviewCandidates(fakeKey, pair, async () => reply({ accepted }))
  assert.deepEqual(result.accepted, [pair[1]])
  const none = await reviewCandidates(fakeKey, pair, async () => reply({ accepted: [] }))
  assert.deepEqual(none.accepted, [])
  assert.equal(none.inputTokens, 150)
  for (const invalid of [
    {}, null, [], { accepted: '0' }, { accepted: [], extra: true }, { accepted: [{}] },
    { accepted: [{ ...fragments[0], explicit: true }] }, { accepted: [{ ...fragments[0], index: '0' }] },
  ]) {
    const rejected = await reviewCandidates(fakeKey, pair, async () => reply(invalid))
    assert.equal(rejected.accepted, null)
    assert.equal(rejected.retryable, false)
    assert.equal(rejected.outputTokens, 31)
  }
})

test('空答案、无效 JSON、工具回复、截断和超大响应均失败，不用零代替未知用量', async () => {
  const choice = (message: object) => Response.json({ choices: [{ finish_reason: 'stop', message }] })
  const content = '{"accepted":[]}'
  for (const response of [
    new Response(''), new Response('not json'), new Response(' '.repeat(70_000)),
    choice({ content: '' }), choice({ content: 'truncated' }), choice({ content, tool_calls: [{}] }),
    Response.json({ choices: [], usage: { prompt_tokens: '42', completion_tokens: -1 } }),
  ]) {
    const result = await reviewCandidates(fakeKey, pair, async () => response)
    assert.deepEqual(result, { accepted: null, inputTokens: null, outputTokens: null, retryable: false })
  }
  const cut = await reviewCandidates(fakeKey, pair, async () => reply({ accepted: fragments }, 'length'))
  assert.equal(cut.accepted, null)
  assert.equal(cut.outputTokens, 31)
})

test('只标记临时故障可重试，每次调用至多提交一次，不回显服务商错误', async () => {
  for (const status of [302, 400, 401, 403, 404, 422, 408, 429, 500, 502, 503, 504]) {
    let calls = 0
    const result = await reviewCandidates(fakeKey, pair, async () => {
      calls++
      return new Response('provider-private', { status })
    })
    assert.equal(calls, 1)
    assert.equal(result.accepted, null)
    assert.equal(result.retryable, [408, 429, 500, 502, 503, 504].includes(status))
    assert.doesNotMatch(JSON.stringify(result), /provider-private|synthetic-placeholder/u)
  }
  const network = await reviewCandidates(fakeKey, pair, async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
  })
  assert.equal(network.retryable, true)
})

test('12 秒覆盖整个复核请求，超时中止且不自行重发', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const signals: AbortSignal[] = []
  const pending = reviewCandidates(fakeKey, pair, async (_, options) => {
    calls++
    assert.ok(options?.signal)
    signals.push(options.signal)
    return new Promise<Response>(() => {})
  })
  t.mock.timers.tick(11_999)
  assert.equal(signals[0].aborted, false)
  t.mock.timers.tick(1)
  const result = await pending
  assert.equal(result.accepted, null)
  assert.equal(result.retryable, true)
  assert.equal(calls, 1)
  assert.equal(signals[0].aborted, true)
})
