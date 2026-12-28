import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mock, test } from 'node:test'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import sharp from 'sharp'
import { createGrsai } from '../../apps/gateway/grsai.ts'
import { imageModel, type ImageRequest } from '../../packages/contracts/image.ts'

// 全部使用内存传输替身，不读取部署凭据。
const key = 'fixture-key'
const id = '001-900719925474099301'
const running = { id, status: 'running' }
const url = 'https://file1.aitohumanize.com/file/fixture.png'
const success = { id, status: 'succeeded', results: [{ url }] }
const request: ImageRequest = { model: imageModel, prompt: '白色水杯 「浅灰」& 正面', aspectRatio: '1:1' }
const unknown = { id: null, status: 'unknown', progress: null, url: null, credits: null, cost: null }

function reply(value: unknown, statusCode = 200) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))
  return Object.assign(Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]), { statusCode, headers: {} })
}

test('异步文生图按原生协议只发一次，查原单只用原节点与原文编号', async () => {
  const sent: string[] = []
  const provider = createGrsai(key, 'grsai.dakka.com.cn', async (endpoint, options, body) => {
    sent.push(options.method + ' ' + endpoint.href)
    assert.equal(options.agent, false)
    assert.ok(options.signal)
    assert.deepEqual(options.headers, {
      Authorization: 'Bearer ' + key, Accept: 'application/json', 'Accept-Encoding': 'identity',
      ...body ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) } : {},
    })
    if (sent.length === 1) {
      assert.equal(body, JSON.stringify({
        model: 'gpt-image-2.6', prompt: request.prompt, aspectRatio: '1024x1024', replyType: 'async', outputFormat: 'png',
      }))
      return reply({ ...running, progress: 0 })
    }
    assert.equal(body, undefined)
    return reply({ ...success, usage: { credits: 600 }, progress: 100, error: '不可暴露的响应原文' })
  })
  const extra = { ...request, employeeId: 'never-send', history: '内部记录' }
  assert.deepEqual(await provider.submit(extra), { ...unknown, ...running, progress: 0 })
  assert.deepEqual(await provider.query(id), { ...unknown, id, status: 'succeeded', progress: 100, url, credits: 600 })
  assert.deepEqual(sent, [
    'POST https://grsai.dakka.com.cn/v1/api/generate',
    'GET https://grsai.dakka.com.cn/v1/api/result?id=' + id,
  ])
})

test('单参考图发送一张无私有元数据的 PNG，非法素材和编号在发包前拒绝', async () => {
  let count = 0
  const provider = createGrsai(key, undefined, async (endpoint, _, body) => {
    count++
    assert.equal(endpoint.hostname, 'grsaiapi.com')
    assert.ok(body)
    const images: unknown = JSON.parse(body).images
    assert.ok(Array.isArray(images) && images.length === 1 && typeof images[0] === 'string')
    const prefix = 'data:image/png;base64,'
    assert.ok(images[0].startsWith(prefix))
    const cleaned = Buffer.from(images[0].slice(prefix.length), 'base64')
    const metadata = await sharp(cleaned).metadata()
    assert.equal(metadata.format, 'png')
    assert.equal(metadata.width, 17)
    assert.equal(metadata.height, 19)
    assert.equal(metadata.exif, undefined)
    assert.equal(metadata.xmp, undefined)
    return reply(running)
  })
  const reference = await sharp({ create: { width: 17, height: 19, channels: 3, background: '#ff7700' } })
    .withExif({ IFD0: { Artist: 'private-fixture' } }).png().toBuffer()
  assert.ok((await sharp(reference).metadata()).exif)
  assert.deepEqual(await provider.submit({ ...request, reference }), { ...unknown, ...running })
  await assert.rejects(provider.submit({ ...request, reference: Buffer.from('not-a-png') }))
  await assert.rejects(provider.query('any&other=1'))
  await assert.rejects(provider.submit({ ...request, prompt: ' ' }))
  assert.throws(() => createGrsai('invalid\nheader'))
  assert.equal(count, 1)
})

test('多参考按原顺序清除每张的私有信息并按指定画幅发送一次，坏图禁止整单发出', async () => {
  const sent: string[] = []
  const provider = createGrsai(key, undefined, async (_, __, body) => {
    sent.push(String(body))
    return reply(running)
  })
  const widths = [21, 17, 19]
  const [reference, ...additionalReferences] = await Promise.all(widths.map(width =>
    sharp({ create: { width, height: 19, channels: 3, background: '#ff7700' } })
      .withExif({ IFD0: { Artist: 'private-fixture' } }).png().toBuffer()))
  const group: ImageRequest = { ...request, reference, additionalReferences, aspectRatio: '9:16' }
  assert.equal((await provider.submit(group)).status, 'running')
  const { images, ...parameters } = JSON.parse(sent[0])
  assert.deepEqual(parameters, {
    model: imageModel, prompt: request.prompt, aspectRatio: '9:16', replyType: 'async', outputFormat: 'png',
  })
  assert.equal(images.length, widths.length)
  for (const [i, src] of images.entries()) {
    const prefix = 'data:image/png;base64,'
    assert.ok(src.startsWith(prefix))
    const metadata = await sharp(Buffer.from(src.slice(prefix.length), 'base64')).metadata()
    assert.equal(metadata.width, widths[i])
    assert.equal(metadata.exif, undefined)
  }
  await assert.rejects(provider.submit({ ...group, reference: undefined }))
  await assert.rejects(provider.submit({ ...group, aspectRatio: 'auto' as ImageRequest['aspectRatio'] }))
  for (const invalid of [[...additionalReferences, reference], [reference, Buffer.from('not-a-png')], Array(1)])
    await assert.rejects(provider.submit({ ...group, additionalReferences: invalid }))
  assert.equal(sent.length, 1)
})

test('断线、重定向、非协议与超限响应均为未知，不重发、不回显错误', async () => {
  for (const response of [null, reply(success, 302), reply(success, 429), reply(success, 500), reply(Buffer.from('bad')),
    reply(Buffer.alloc(65_537)), reply({ status: 'succeeded', data: success }), reply({ id: 123, status: 'failed' })]) {
    let calls = 0
    const provider = createGrsai(key, undefined, async () => {
      calls++
      if (!response) throw new Error('synthetic-secret')
      return response
    })
    assert.deepEqual(await provider.submit(request), unknown)
    assert.equal(calls, 1)
    if (response) assert.equal(response.destroyed, true)
  }
})

test('握手前中断可确认未发送，握手后中断仍需查单，均只请求一次', async () => {
  for (const secure of [false, true]) {
    const spy = mock.method(https, 'request', () => {
      const req = new EventEmitter()
      const socket = new EventEmitter()
      return Object.assign(req, { end() {
        req.emit('socket', socket)
        if (secure) socket.emit('secureConnect')
        req.emit('error', new Error('合成断线'))
      } })
    })
    syncBuiltinESMExports()
    try {
      const provider = createGrsai(key, 'grsai.dakka.com.cn')
      assert.equal((await provider.submit(request)).status, secure ? 'unknown' : 'not-sent')
      assert.equal(spy.mock.callCount(), 1)
      assert.equal((await provider.query(id)).status, 'unknown')
    } finally {
      spy.mock.restore()
      syncBuiltinESMExports()
    }
  }
})

test('查单拒绝异号，未知状态保留可信编号，不把未知积分记为零或把积分记成费用', async () => {
  const query = (value: unknown, code = 200) => createGrsai(key, undefined, async () => reply(value, code)).query(id)
  assert.deepEqual(await query({ ...success, id: id.slice(2), usage: { credits: 600 } }), unknown)
  assert.deepEqual(await query({ ...success, status: 'novel', progress: -1 }), { ...unknown, id })
  assert.deepEqual(await query({ ...success, results: [{ url }, { url }] }), { ...unknown, id })
  assert.deepEqual(await query({ ...success, usage: { credits: 0, cost: 999 } }),
    { ...unknown, id, status: 'succeeded', url, credits: 0 })
  assert.deepEqual(await query({ ...running, usage: { credits: '5' } }), { ...unknown, ...running })
  for (const status of ['failed', 'violation']) {
    assert.deepEqual(await query({ id, status, error: 'private' }, 400), { ...unknown, id, status })
  }
  assert.deepEqual(await query({ error: 'not found' }, 400), unknown)
})
