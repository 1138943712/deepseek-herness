import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { downloadImage } from '../../apps/gateway/image-download.ts'

// 地址仅用于测试公网判断。所有解析和连接均为内存替身，不使用真实网络。
const hostname = 'file1.aitohumanize.com'
const source = 'https://' + hostname + '/file/fixture.png?signature=fixture-private'
const publicIp = '93.184.216.34'
const resolve = async () => [publicIp]
const invalid = /^Error: 图片未通过归档校验$/u
const fixture = () => sharp({ create: { width: 29, height: 32, channels: 4, background: '#142793' } })
function response(bytes: Buffer) {
  return Object.assign(Readable.from([bytes.subarray(0, 12), bytes.subarray(12)]), {
    headers: { 'content-type': 'image/png', 'content-length': String(bytes.length) },
    socket: { remoteAddress: publicIp }, statusCode: 200,
  })
}

test('拒绝内部域名和非公网地址，包括混合解析结果，不发下载请求', async () => {
  let resolutions = 0
  let requests = 0
  const send = async () => {
    requests++
    throw new Error('不应执行连接')
  }
  for (const value of ['https://localhost/info', 'https://127.0.0.1/file', 'data:image/png;base64,YQ==',
    'https://[::1]/', 'http://' + hostname, 'https://actor@' + hostname, 'https://' + hostname + '.invalid/',
    'https://' + hostname + ':8443/file', 'https://svc.internal/file', 'https://printer.local/file',
    source + '#private', 'invalid']) {
    await assert.rejects(downloadImage(value, async () => { resolutions++; return [publicIp] }, send), invalid)
  }
  assert.equal(resolutions, 0)
  for (const ip of ['0.0.0.0', '127.0.0.1', '169.254.169.254', '100.100.100.200', '168.63.129.16',
    '10.0.1.1', '192.168.1.1', '172.16.0.1', '198.18.0.1', '192.0.2.33', '224.0.0.1', '255.255.255.255',
    '::1', '::ffff:127.0.0.1', 'fd00::1', 'not-ip']) {
    await assert.rejects(downloadImage(source, async () => [publicIp, ip], send), invalid)
  }
  assert.equal(requests, 0)
})

test('只向固定 IP 与原 TLS 主机发无凭据的 GET，保留 PNG 像素和实际尺寸，去除 EXIF 后计算摘要', async () => {
  let requests = 0
  const raw = await fixture().withExif({ IFD0: { Artist: 'internal-marker' } }).png().toBuffer()
  assert.ok(raw.includes('internal-marker'))
  const result = await downloadImage(source, resolve, async options => {
    requests++
    assert.equal(options.hostname, publicIp)
    assert.equal(options.servername, hostname)
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(options.agent, false)
    assert.equal(options.method, 'GET')
    assert.equal(options.path, '/file/fixture.png?signature=fixture-private')
    assert.deepEqual(options.headers, { Host: hostname, Accept: 'image/png', 'Accept-Encoding': 'identity' })
    return response(raw)
  })
  assert.equal(requests, 1)
  assert.equal(result.width, 29)
  assert.equal(result.height, 32)
  assert.equal(result.sha256, createHash('sha256').update(result.bytes).digest('hex'))
  assert.equal(result.bytes.includes('internal-marker'), false)
  assert.deepEqual(await sharp(raw).raw().toBuffer(), await sharp(result.bytes).raw().toBuffer())
  const plain = await fixture().png().toBuffer()
  assert.deepEqual((await downloadImage(source, resolve, async () => response(plain))).bytes, plain)
  for (const host of ['file3.aitohumanize.com', 'file6.aitohumanize.com', 'cdn.example.org']) {
    const shard = source.replace(hostname, host)
    assert.deepEqual((await downloadImage(shard, resolve, async options => {
      assert.equal(options.servername, host)
      assert.deepEqual(options.headers,{Host:host,Accept:'image/png','Accept-Encoding':'identity'})
      return response(plain)
    })).bytes, plain)
  }
})

test('系统全为虚拟地址时仅将域名交给指定 DoH，校验证书和问题、答案、真实连接，绝不直连虚拟地址', async () => {
  const virtual = async () => ['198.18.1.2', '198.19.1.3']
  const query = { name: hostname, type: 1 }
  const answer = { ...query, data: publicIp }
  const valid = { Status: 0, TC: false, Question: [query], Answer: [answer] }
  const png = await fixture().png().toBuffer()
  function dns(data: unknown) {
    const reply = response(Buffer.from(JSON.stringify(data)))
    reply.headers['content-type'] = 'application/dns-json'
    reply.socket.remoteAddress = '1.1.1.1'
    return reply
  }
  const calls: string[] = []
  const result = await downloadImage(source, virtual, async options => {
    calls.push(String(options.hostname))
    if (options.hostname === '1.1.1.1') {
      assert.equal(options.method, 'GET')
      assert.equal(options.rejectUnauthorized, true)
      assert.equal(options.servername, 'cloudflare-dns.com')
      assert.equal(new Headers(options.headers as Record<string,string>).get('Host'),options.servername)
      assert.equal(options.path, '/dns-query?name=' + hostname + '&type=A')
      assert.doesNotMatch(JSON.stringify(options), /fixture-private/u)
      return dns(valid)
    }
    assert.equal(options.servername, hostname)
    return response(png)
  })
  assert.deepEqual(result.bytes, png)
  assert.deepEqual(calls, ['1.1.1.1', publicIp])
  let handshakes=0, files=0
  const reset=Object.assign(new Error('连接重置'),{code:'ECONNRESET'})
  await downloadImage(source,virtual,async options=>{
    if(options.hostname==='1.1.1.1') {
      if(++handshakes<4) throw reset
      return dns(valid)
    }
    assert.equal(options.hostname,publicIp)
    if(++files<2) throw reset
    return response(png)
  })
  assert.deepEqual([handshakes,files],[4,2])
  for(const [error,limit] of [[reset,4],[Object.assign(new Error(),{code:'CERT_HAS_EXPIRED'}),1]] as const) {
    let attempts=0
    await assert.rejects(downloadImage(source,virtual,async()=>{attempts++;throw error}),invalid)
    assert.equal(attempts,limit)
  }
  for (const change of [{ Status: 2 }, { TC: true }, { Question: [{ ...query, type: 28 }] },
    { Answer: [answer, { ...answer, data: '127.0.0.1' }] }, { Answer: [{ ...answer, data: '198.18.1.4' }] },
    { Answer: [{ ...answer, name: 'unexpected.invalid' }] }, { Answer: [] }]) {
    let requests = 0
    await assert.rejects(downloadImage(source, virtual, async () => { requests++; return dns({ ...valid, ...change }) }), invalid)
    assert.equal(requests, 1)
  }
})

test('连接地址不一致、跳转、断传、超限和异常响应全部拒绝，错误不含链接或重定向目标', async () => {
  const bytes = await fixture().png().toBuffer()
  for (const change of [
    { socket: { remoteAddress: '127.0.0.1' } }, { socket: { remoteAddress: '8.8.8.8' } },
    { statusCode: 302, headers: { location: 'https://redirect.invalid/file' } }, { statusCode: 206 },
    { headers: { 'content-type': 'text/html' } }, { headers: { 'content-length': String(bytes.length + 1) } },
    { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }, { headers: { 'content-encoding': 'gzip' } },
  ]) {
    const reply = response(bytes)
    Object.assign(reply, change)
    let calls = 0
    await assert.rejects(downloadImage(source, resolve, async () => { calls++; return reply }), invalid)
    assert.equal(calls, 1)
    assert.equal(reply.destroyed, true)
  }
  await assert.rejects(downloadImage(source, resolve, async () => { throw new Error(source) }), invalid)
})

test('拒绝伪图片、CRC 错误、截断、拼接、伪造尺寸、像素损坏和未声明长度的超大响应', async () => {
  const bytes = await fixture().png().toBuffer()
  const tooWide = Buffer.from(bytes)
  tooWide.writeUInt32BE(20_000, 16)
  tooWide.writeUInt32BE(crc32(tooWide.subarray(12, 29)), 29)
  const corrupted = Buffer.from(bytes)
  const offset = corrupted.indexOf('IDAT')
  const end = offset + 4 + corrupted.readUInt32BE(offset - 4)
  corrupted[offset + 4] ^= 0xff
  const invalidCrc = Buffer.from(corrupted)
  corrupted.writeUInt32BE(crc32(corrupted.subarray(offset, end)), end)
  for (const data of [Buffer.from('<svg></svg>'), invalidCrc, tooWide, corrupted,
    bytes.subarray(0, bytes.length - 4), Buffer.concat([bytes, bytes]), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    const reply = Object.assign(response(data), { headers: { 'content-type': 'application/octet-stream' } })
    await assert.rejects(downloadImage(source, resolve, async () => reply), invalid)
  }
})
