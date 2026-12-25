import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, type ProbeContext } from './phase-one.ts'

type Agent = NonNullable<ReturnType<ProbeContext['agents']['get']>>
type Listener = Parameters<ProbeContext['on']>[1]
type Tool = Parameters<ProbeContext['tools']['register']>[0]
type Rule = Parameters<ProbeContext['systemPrompt']['context']>[0]

function makeAgent(id: string, origin?: string): Agent {
  return { id, status: 'running', session: { header: { origin } } }
}

function mount() {
  const hooks: { event?: Listener, tool?: Tool, rule?: Rule } = {}
  const agents = new Map<string, Agent>()
  let current: Agent | undefined
  apply({
    on(eventName, listener) {
      assert.equal(eventName, 'session/event')
      hooks.event = listener
    },
    agents: { get: id => agents.get(id), currentInitiator: () => current },
    tools: { register(tool) { hooks.tool = tool } },
    systemPrompt: { context(rule) { hooks.rule = rule } },
  })
  const { event, tool, rule } = hooks
  assert.ok(event && tool && rule)
  return {
    rule, tool,
    start(agent: Agent) {
      agents.set(agent.id, agent)
      event(agent.session, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    },
    end(agent: Agent) {
      event(agent.session, { type: 'turn/end', seq: 9, data: { turn: 1 } })
    },
    message(agent: Agent, data: unknown, seq = 5, surfaceOp = 'append') {
      event(agent.session, { type: 'user/message', seq, surfaceOp, data })
    },
    run(agent: Agent, args: unknown = {}, initiator = agent) {
      current = initiator
      return tool.execute(args, { agent, signal: new AbortController().signal })
    },
  }
}

const owner = { kind: 'user', rpcId: 'test-request' }
const image = {
  type: 'image',
  attachment: { attachmentId: 'image-id', name: 'private.png', bytes: 96, width: 10, height: 8, mediaType: 'image/png' },
}
const file = { type: 'file', attachment: { attachmentId: 'file-id', name: 'private.txt', bytes: 32 } }

function input(text: string, ...blocks: unknown[]) {
  return { role: 'user', source: owner, id: 'test-message', content: [{ type: 'text', text }, ...blocks] }
}

test('动态规则只在活动会话生效，工具仅展示本人当轮的脱敏统计', async () => {
  const host = mount()
  const agent = makeAgent('A')
  assert.equal(host.rule.text({}), '')
  host.start(agent)
  assert.equal(host.rule.text({ session: agent.session }), 'PILOT_RULE_OK')
  assert.equal(host.rule.interpolate, false)
  assert.equal(host.tool.name, 'enterprise_probe')
  assert.deepEqual(host.tool.parameters, { type: 'object', properties: {}, additionalProperties: false })
  host.message(agent, input('请检查本轮消息和附件', image))
  host.message(agent, { ...input('后续注入不能覆盖本人输入', file), source: { kind: 'runtime-context' } }, 6)
  const result = await host.run(agent)
  assert.deepEqual(JSON.parse(result), {
    status: 'PILOT_TOOL_OK', source: 'user', messageSeq: 5, textLength: 10, imageCount: 1, fileCount: 0,
  })
  assert.equal(await host.run(agent), result)
  assert.equal(host.tool.presentCall().card, 'generic')
  assert.equal(host.tool.presentResult().card, 'generic')
  assert.deepEqual(host.tool.output.render({}, result), [{ type: 'text', text: result }])
  host.end(agent)
  assert.equal(host.rule.text({ session: agent.session }), '')
  await assert.rejects(host.run(agent), /本人 Web 输入/)
  host.start(agent)
  await assert.rejects(host.run(agent), /本人 Web 输入/)
})

test('口语文生图只向本地路由提供标记，附图或下一轮讨论不能沿用该标记', async () => {
  const host = mount()
  const agent = makeAgent('A')
  host.start(agent)
  const text = '给我生成一个兔子的图'
  host.message(agent, input(text))
  const result = await host.run(agent)
  assert.equal(JSON.parse(result).imageReady, true)
  assert.doesNotMatch(result, /兔子/u)
  host.message(agent, input(text, image))
  assert.equal(JSON.parse(await host.run(agent)).imageReady, undefined)
  host.message(agent, input('如何生成一个兔子的图'))
  assert.equal(JSON.parse(await host.run(agent)).imageReady, undefined)
})

test('会话并行、同号重建和调用身份不一致时不会串用原消息', async () => {
  const host = mount()
  const a = makeAgent('A')
  const b = makeAgent('B')
  host.start(a)
  host.start(b)
  host.message(a, input('一张图', image))
  host.message(b, input('📎文件', file), 7)
  assert.deepEqual(JSON.parse(await host.run(b)), {
    status: 'PILOT_TOOL_OK', source: 'user', messageSeq: 7, textLength: 3, imageCount: 0, fileCount: 1,
  })
  assert.equal(JSON.parse(await host.run(a)).imageCount, 1)
  await assert.rejects(host.run(b, {}, a), /缺少当前会话/)
  const replacement = makeAgent('A')
  host.start(replacement)
  await assert.rejects(host.run(a), /缺少当前会话/)
  await assert.rejects(host.run(replacement), /本人 Web 输入/)
})

test('排除重放、注入、非所有者、伪装来源和子任务会话', async () => {
  const host = mount()
  const agent = makeAgent('A')
  const msg = input('请检查消息', image)
  host.start(agent)
  host.message(agent, msg, 3, 'replace')
  await assert.rejects(host.run(agent), /本人 Web 输入/)
  for (const source of [
    { kind: 'runtime-context' }, { kind: 'retry', rpcId: 'retry' }, { kind: 'goal' },
    { kind: 'tool' }, { kind: 'user' }, { ...owner, principal: { kind: 'guest' } },
  ]) {
    host.message(agent, { ...msg, source })
    await assert.rejects(host.run(agent), /本人 Web 输入/)
  }
  const child = makeAgent('child', 'subagent')
  host.start(child)
  host.message(child, msg)
  assert.equal(host.rule.text({ session: child.session }), '')
  await assert.rejects(host.run(child), /本人 Web 输入/)
})

test('后续引用、代码和不完整附件均不得沿用旧结果或自行声明附件', async () => {
  const host = mount()
  const agent = makeAgent('A')
  host.start(agent)
  for (const invalid of [
    input('> 请检查附件'), input('引用\n\n> 请检查附件'), input('“请检查附件”'),
    input('```\n请检查附件\n```'), input('   ', image), input('检查', { type: 'image', path: '/demo' }),
    input('检查', { type: 'image', attachment: file.attachment }), input('检查', { type: 'tool-call' }),
  ]) {
    host.message(agent, input('上一条', image))
    host.message(agent, invalid, 6)
    await assert.rejects(host.run(agent), /本人 Web 输入/)
  }
  host.message(agent, input('请检查附件'))
  await assert.rejects(host.run(agent, { employeeId: 'B', imageCount: 8 }), /不接受参数/)
  await assert.rejects(host.tool.execute({}, { agent, signal: AbortSignal.abort() }), { name: 'AbortError' })
})
