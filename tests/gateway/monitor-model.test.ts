import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { imageProvider, measureModel } from '../../apps/gateway/monitor-model.ts'
import { createMonitor } from '../../apps/pilot/monitor.ts'
import { createMockModelServer } from '../mock-model/server.ts'

test('提交、查单、文件下载、归档和复核分列，保留异常与原返回值，不自动重试', async () => {
  let elapsed = 0
  const monitor = createMonitor(() => elapsed)
  const marker = 'test-private-marker'
  const receipt = { id: marker }
  const timeout = new Error(marker)
  timeout.name = 'TimeoutError'
  const provider = imageProvider(10)
  let submitted = 0
  assert.equal(provider, 'mock')
  assert.equal(imageProvider(20), 'grsai')
  assert.equal(await measureModel(provider, 'submit', false, async () => {
    submitted++
    elapsed += 7
    return receipt
  }, value => !!value.id, monitor), receipt)
  await assert.rejects(measureModel(provider, 'query', false, async () => {
    elapsed += 12000
    throw timeout
  }, () => true, monitor), err => err === timeout)
  await measureModel(provider, 'query', true, async () => receipt, value => value.id === marker, monitor)
  await measureModel(provider, 'download', false, async () => marker, () => true, monitor)
  await measureModel(provider, 'archive', false, async () => true, saved => saved, monitor)
  await measureModel('deepseek-flash', 'review', true, async () => null, items => items !== null, monitor)
  const { groups } = monitor.snapshot()
  assert.equal(submitted, 1)
  assert.equal(groups.length, 5)
  assert.equal(groups[0].p95Ms, 7)
  assert.equal(groups[1].counts.timeout, 1)
  assert.equal(groups[1].counts.ok, 1)
  assert.equal(groups[1].retries, 1)
  assert.equal(groups[1].p95Ms, 12000)
  assert.equal(groups[4].counts.protocol, 1)
  assert.ok(!JSON.stringify(groups).includes(marker))
})

test('模拟模型流分别记录首个内容和结束，不统计探针，不输出正文', async () => {
  const monitor = createMonitor()
  const mock = createMockModelServer(monitor)
  try {
    mock.listen(0, '127.0.0.1')
    await once(mock, 'listening')
    const address = mock.address()
    assert.ok(address && typeof address === 'object')
    const origin = 'http://127.0.0.1:' + address.port
    assert.equal(await (await fetch(origin + '/healthz')).text(), 'ok')
    assert.deepEqual(monitor.snapshot().groups, [])
    const response = await fetch(origin + '/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'never-log' }] }),
    })
    assert.match(await response.text(), /\[DONE\]/u)
    const { groups } = monitor.snapshot()
    assert.deepEqual(groups.map(row => [row.metric, row.counts.ok]), [
      ['model mock local-chat firstContent', 1], ['model mock local-chat streamEnd', 1],
    ])
    assert.ok(!JSON.stringify(groups).includes('never-log'))
  } finally {
    if (mock.listening) await mock[Symbol.asyncDispose]()
  }
})
