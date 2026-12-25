import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImageInputType, ImageMode, ImageStage, imageModel, imagePath, type ImageTask } from '../../packages/contracts/image.ts'
import { imageReply, imageTool, imageTurn, type ImageTurn, type Session } from './image.ts'
import { ownerMessage } from './memory.ts'
import type { gateway } from './gateway.ts'

const source = { kind: 'user', rpcId: 'rpc' }
const session: Session = { id: 'session #123', header: {} }
const agent = { id: 'agent', status: 'running', session }
const exec = { agent, signal: AbortSignal.timeout(30_000) }
const body = '保留杯身颜色和把手形状，换个背景生成一张主图'
const message = { role: 'user', source, id: 'event&789', content: [{ type: 'text', text: '【参考图 #8412】' + body }] }
const task: ImageTask = {
  taskId: '42459a07-1a51-411e-a0ed-b97a44b2e72c', stageCode: ImageStage.Registered, resultCode: null,
  isReconciling: false, frozenAt: null, failureCode: null, assetId: null, publicId: null,
  createdAt: '2026-12-25T00:00:00Z', executionModeCode: ImageMode.Mock,
  inputTypeCode: ImageInputType.Reference, progress: 0, memoryRefs: [], modelId: imageModel,
}
const envelope = JSON.stringify({ code: 200, data: task, message: '已登记' })
function prepare(data: unknown = message, ready = Promise.resolve(true), scope = session) {
  const owner = ownerMessage(data)
  return owner && imageTurn(scope, data, owner, ready)
}
function mount(send: typeof gateway, current: () => ImageTurn | undefined) {
  return imageTool({ get: () => agent, currentInitiator: () => agent }, current, send)
}

test('只有当前本人纯文本指令可以建单，插件固定引用与原始消息编号，模型不能指定参数', async () => {
  const turn = prepare()
  assert.ok(turn)
  assert.deepEqual(turn.input, { sessionId: session.id, sourceMessageId: message.id, outputIndex: 1,
    instruction: body, inputTypeCode: ImageInputType.Reference, referenceAssetIds: ['8412'] })
  assert.equal(prepare(message, undefined, { ...session, header: { origin: 'subagent' } }), undefined)
  for (const invalid of [{ role: 'assistant' }, { source: { ...source, principal: {} } },
    { source: { ...source, kind: 'tool' } }, { content: [...message.content, { type: 'image' }] },
    { content: [...message.content, { type: 'file' }] }]) assert.equal(prepare({ ...message, ...invalid }), undefined)
  const tool = mount(async () => assert.fail('不应该登记'), () => turn)
  for (const args of [{ employeeId: '101' }, { prompt: '写生图提示词' }, { referenceAssetIds: ['812'] }, null])
    await assert.rejects(tool.execute(args, exec))
  await assert.rejects(tool.execute({}, { ...exec, agent: { ...agent } }))
  await assert.rejects(tool.execute({}, { ...exec, signal: AbortSignal.abort() }))
})

test('等待原消息确认期间切换会话或清空输入，已失效请求不能继续登记', async () => {
  let turn = prepare()
  const tool = mount(async () => assert.fail('已失效'), () => turn)
  const waiting = tool.execute({}, exec)
  turn = undefined
  await assert.rejects(waiting, /未确认/)
  turn = prepare(message, Promise.resolve(false))
  await assert.rejects(tool.execute({}, exec), /未确认/)
})

test('一次提交，两次同时请求复用回执，丢失时仅按同一消息只读查回', async () => {
  for (const lost of [false, true]) {
    const turn = prepare()
    assert.ok(turn)
    let submits = 0
    let reads = 0
    const tool = mount(async (path, data) => {
      if (data) {
        submits++
        assert.equal(path, imagePath)
        assert.deepEqual(data, turn.input)
        if (lost) throw Error('测试断线')
        return { status: 202, body: envelope }
      }
      reads++
      assert.equal(path, imagePath + '/lookup?sessionId=session+%23123&sourceMessageId=event%26789&outputIndex=1')
      return { status: 200, body: envelope }
    }, () => turn)
    const [first, second] = await Promise.all([tool.execute({}, exec), tool.execute({}, exec)])
    assert.equal(first, second)
    assert.equal(submits, 1)
    assert.equal(reads, Number(lost))
    assert.deepEqual(JSON.parse(first), { taskId: task.taskId, inputTypeCode: task.inputTypeCode,
      executionModeCode: task.executionModeCode })
    assert.equal(imageReply(first, 'b'), imageReply(first, 'a'))
    assert.doesNotMatch(imageReply(first, 'a'), /任务编号/u)
    assert.ok(!imageReply(first, 'a').endsWith('\n'+task.taskId))
    assert.match(imageReply(first, 'b'), /模拟参考图生图任务已登记.*127\.0\.0\.1:18681\/portal#image-/u)
  }
})

test('异常响应、服务端拒绝、查不到或错配任务不误报成功，不暴露原文或重发写入', async () => {
  for (const result of [
    { status: 500, body: envelope }, { status: 202, body: envelope.replace('200', '"200"') },
    { status: 200, body: envelope.replace('Code":20', 'Code":10') }, { status: 200, body: 'sensitive' },
    { status: 404, body: JSON.stringify({ code: 40401, data: null, message: 'sensitive' }) },
  ]) {
    const turn = prepare()
    let submits = 0
    const tool = mount(async (_, data) => {
      if (data) { submits++; return result }
      return { status: 404, body: JSON.stringify({ code: 40401, data: null, message: 'sensitive' }) }
    }, () => turn)
    for (let i = 0; i < 2; i++) {
      const reply = imageReply(await tool.execute({}, exec), 'a')
      assert.match(reply, /核对原单|找不到该内容/u)
      assert.doesNotMatch(reply, /sensitive|任务已登记/u)
    }
    assert.equal(submits, 1)
  }
})
