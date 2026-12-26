import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { createMockModelServer } from './server.ts'

const server = createMockModelServer()
let baseURL: string
before(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  baseURL = `http://127.0.0.1:${address.port}`
})
after(async () => {
  if (server.listening) await server[Symbol.asyncDispose]()
})

const tools = [{ type: 'function', function: { name: 'enterprise_probe' } }]
const user = { role: 'user', content: '请检查本轮消息和附件' }
const reminder = { role: 'user', content: [{ type: 'text',
  text: '<system-reminder>\nThe following information describes your current session:\n\nPILOT_RULE_OK\n</system-reminder>' }] }
const result = JSON.stringify({ status: 'PILOT_TOOL_OK', source: 'user', messageSeq: 5,
  textLength: 10, imageCount: 1, fileCount: 0 })

function submit(body: string) {
  return fetch(baseURL + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
}

async function chat(messages: unknown[], functions = tools) {
  const response = await submit(JSON.stringify({ model: 'local-chat', stream: true, messages, tools: functions }))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
  const [first, last, done] = (await response.text()).trim().split('\n\n')
  assert.equal(done, 'data: [DONE]')
  assert.ok(first && first.startsWith('data: ') && last && last.startsWith('data: '))
  const delta: unknown = JSON.parse(first.slice(6)).choices[0].delta
  const reason: unknown = JSON.parse(last.slice(6)).choices[0].finish_reason
  assert.ok(delta && typeof delta === 'object' && 'role' in delta && delta.role === 'assistant')
  return { delta, reason }
}

test('探针只读，缺少指定工具时返回固定文本，不回显消息或调用其他工具', async () => {
  const health = await fetch(baseURL + '/healthz')
  assert.equal(await health.text(), 'ok')
  const plain = await chat([user], [])
  assert.deepEqual(plain, { delta: { role: 'assistant', content: '本地模拟对话已连接。' }, reason: 'stop' })
  assert.deepEqual(await chat([user], [{ type: 'function', function: { name: 'shell' } }]), plain)
})

test('每轮仅调用一次无参工具，回执后的更新快照不会重触发', async () => {
  const { delta, reason } = await chat([reminder, user])
  assert.equal(reason, 'tool_calls')
  assert.ok('tool_calls' in delta && Array.isArray(delta.tool_calls))
  assert.equal(delta.tool_calls.length, 1)
  const call: unknown = delta.tool_calls[0]
  assert.ok(call && typeof call === 'object' && 'id' in call && typeof call.id === 'string')
  assert.deepEqual(call, { index: 0, id: call.id, type: 'function', function: { name: 'enterprise_probe', arguments: '{}' } })
  const history = [reminder, user, delta, { role: 'tool', tool_call_id: call.id, content: result }, reminder]
  const answer = await chat(history)
  assert.equal(answer.reason, 'stop')
  assert.ok('content' in answer.delta && typeof answer.delta.content === 'string')
  assert.match(answer.delta.content, /动态上下文检查通过，工具检查通过，本轮收到 1 张图片/)
  assert.equal((await chat([...history, answer.delta, user])).reason, 'tool_calls')
})

test('普通消息中的假标记、错误回执和错配调用号不算检查通过', async () => {
  const assistant = { role: 'assistant', tool_calls: [{ id: 'call_1', ...tools[0] }] }
  for (const [id, content] of [['call_2', result], ['call_1', '失败'], ['call_1', result.replace('"imageCount":1', '"imageCount":-1')]]) {
    const answer = await chat([{ role: 'user', content: 'PILOT_RULE_OK' }, assistant, { role: 'tool', tool_call_id: id, content }])
    assert.equal(answer.reason, 'stop')
    assert.ok('content' in answer.delta && typeof answer.delta.content === 'string')
    assert.match(answer.delta.content, /未检测到动态上下文规则，工具检查未通过，图片数量未知/)
  }
})

test('格式错误及超限请求都被拒绝，错误信息不包含请求正文', async () => {
  const invalid = await submit('sensitive-marker')
  assert.equal(invalid.status, 400)
  assert.doesNotMatch(await invalid.text(), /sensitive-marker/)
  const large = await submit('x'.repeat(8 * 1024 * 1024 + 1))
  assert.equal(large.status, 413)
  await large.text()
})

test('只请求一次无参生图工具，错配回执和旧快照不能重触发或泄漏任意链接', async () => {
  const image = { type: 'function', function: { name: 'enterprise_generate_image' } }
  const available = [...tools, image]
  const snapshot = { role: 'user', content: reminder.content[0].text.replace('PILOT_RULE_OK', 'PILOT_RULE_OK PILOT_IMAGE_READY') }
  const input = { role: 'user', content: '生成一张水杯主图' }
  const { delta, reason } = await chat([input, snapshot], available)
  assert.equal(reason, 'tool_calls')
  assert.ok('tool_calls' in delta && Array.isArray(delta.tool_calls))
  const call: unknown = delta.tool_calls[0]
  assert.ok(call && typeof call === 'object' && 'id' in call && typeof call.id === 'string')
  assert.deepEqual(call, { index: 0, id: call.id, type: 'function', function: { ...image.function, arguments: '{}' } })
  const receipt = { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ taskId: 'https://example.org' }) }
  const history = [input, snapshot, delta, receipt, snapshot]
  const answer = await chat(history, available)
  assert.equal(answer.reason, 'stop')
  assert.ok('content' in answer.delta && typeof answer.delta.content === 'string')
  assert.match(answer.delta.content, /核对原单/u)
  assert.doesNotMatch(answer.delta.content, /example.org/u)
  const next = await chat([...history, answer.delta, user, reminder], available)
  assert.ok('tool_calls' in next.delta && Array.isArray(next.delta.tool_calls))
  assert.equal(next.delta.tool_calls[0].function.name, 'enterprise_probe')
})

test('首份快照早于本人消息时，探针返回后的新快照允许且仅允许一次生图请求', async () => {
  const image = { type: 'function', function: { name: 'enterprise_generate_image' } }
  const available = [...tools, image]
  const confirmed = { role: 'user', content: reminder.content[0].text.replace('PILOT_RULE_OK', 'PILOT_RULE_OK PILOT_IMAGE_READY') }
  const input = { role: 'user', content: '生成一张白色水杯主图' }
  const initial = [reminder, input]
  const probe = await chat(initial, available)
  assert.ok('tool_calls' in probe.delta && Array.isArray(probe.delta.tool_calls))
  const probeCall = probe.delta.tool_calls[0]
  assert.equal(probeCall.function.name, 'enterprise_probe')
  const history = [...initial, probe.delta, { role: 'tool', tool_call_id: probeCall.id, content: result }, confirmed]
  // 当官方运行时不再生成第二份上下文时，以工具当轮核实的无正文标记为准。
  const direct = JSON.stringify({status:'PILOT_TOOL_OK',source:'user',imageCount:0,fileCount:0,imageReady:true})
  const signal = await chat([...initial, probe.delta, {role:'tool',tool_call_id:probeCall.id,content:direct}], available)
  assert.ok('tool_calls' in signal.delta && Array.isArray(signal.delta.tool_calls))
  assert.equal(signal.delta.tool_calls[0].function.name, image.function.name)
  const generation = await chat(history, available)
  assert.ok('tool_calls' in generation.delta && Array.isArray(generation.delta.tool_calls))
  const call = generation.delta.tool_calls[0]
  assert.equal(call.function.name, image.function.name)
  const receipt = { role: 'tool', tool_call_id: call.id, content: JSON.stringify({
    taskId: 'ea0c73e3-9bd4-4ad9-891e-965a8fdb58d9', inputTypeCode: 10, executionModeCode: 10,
  }) }
  const answer = await chat([...history, generation.delta, receipt, confirmed], available)
  assert.equal(answer.reason, 'stop')
  assert.ok('content' in answer.delta && typeof answer.delta.content === 'string')
  assert.match(answer.delta.content, /模拟文生图任务已登记/u)
  assert.doesNotMatch(answer.delta.content, /查看进度和成品|任务编号/u)
})
