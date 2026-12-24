import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http, { type IncomingMessage, type RequestOptions, type ServerResponse } from 'node:http'
import net, { type Socket } from 'node:net'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../../apps/gateway/relay.ts'

const authority = 'localhost:18682'
const origin = 'http://' + authority
const launch = origin + '/?token=' + Buffer.alloc(32, 1).toString('base64url')
const cookieName = 'dsh-auth-' + createHash('sha256').update(authority).digest('base64url')
const cookie = (n: number) => cookieName + '=v1.test' + n + '.' + 's'.repeat(43)
const direct = http.request

/** 两端仅监听临时 Unix 套接字。假令牌在内存中合成，测试不读取部署目录。 */
async function fixture(t: TestContext) {
  const root = fs.mkdtempSync('/tmp/dsh-relay-')
  const front = root + '/front.sock'
  const back = root + '/back.sock'
  const relay = createRelay(origin)
  const invalid = new Set<string>()
  const sessions = new Set<string>()
  const received: IncomingMessage[] = []
  const sockets = new Set<Socket>()
  const state = {
    launch, exchanges: 0,
    valid: async (id: string) => !invalid.has(id),
    nativeCookie: cookie,
    serve: (_req: IncomingMessage, res: ServerResponse) => { res.end('ok') },
  }
  t.mock.method(fs, 'readFileSync', (path: string) => {
    assert.equal(path, '/run/relay/launch.url')
    return state.launch
  })
  t.mock.method(http, 'request', (options: RequestOptions) => {
    assert.equal(options.socketPath, '/run/relay/web.sock')
    return direct({ ...options, socketPath: back })
  })
  const upstream = http.createServer((req, res) => {
    if (req.url === launch.slice(origin.length)) {
      assert.equal(req.headers.host, authority)
      assert.equal(req.headers.cookie, undefined)
      state.exchanges++
      res.writeHead(303, { location: './', 'set-cookie': [state.nativeCookie(state.exchanges) + '; HttpOnly', 'unused=value'] }).end()
      return
    }
    received.push(req)
    state.serve(req, res)
  })
  const session = (req: IncomingMessage) => {
    const id = String(req.headers['x-test-session'] ?? 'a')
    sessions.add(id)
    return { id, valid: () => state.valid(id) }
  }
  const gateway = http.createServer((req, res) => { void relay.http(req, res, session(req)) })
  gateway.on('upgrade', (req, socket, head) => { void relay.upgrade(req, socket, head, session(req)) })
  const servers = [gateway, upstream]
  t.after(async () => {
    for (const id of sessions) relay.revoke(id)
    for (const socket of sockets) socket.destroy()
    await Promise.all(servers.filter(server => server.listening).map(server => server[Symbol.asyncDispose]()))
    fs.rmSync(root, { recursive: true, force: true })
  })
  for (const server of servers) {
    server.on('connection', socket => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    })
    server.listen(server === gateway ? front : back)
    await once(server, 'listening')
  }
  async function get(path: string, headers: Record<string, string> = {}, body?: string) {
    const req = direct({
      socketPath: front, path, agent: false, method: body === undefined ? 'GET' : 'POST',
      headers: { host: authority, origin, ...headers },
    })
    req.end(body)
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      req.once('response', resolve)
      req.once('error', reject)
    })
    let data = ''
    for await (const chunk of response) data += chunk
    return { status: response.statusCode, headers: response.headers, data }
  }
  return { front, relay, get, invalid, received, state, upstream }
}

test('同一登录并发只交换一次，不同登录独立，原生协议、范围下载和响应头按规则传递', async t => {
  const { get, state, received } = await fixture(t)
  state.serve = (_, res) => {
    res.writeHead(206, {
      'content-type': 'image/png', 'content-range': 'bytes 0-1/8', 'set-cookie': 'private=value',
      'cache-control': 'public, max-age=1000', connection: 'close, x-hidden', 'x-hidden': 'hidden',
    }).end('ab')
  }
  const headers = {
    'x-employee-id': 'b', 'x-forwarded-for': 'b', forwarded: 'for=b', authorization: 'Bearer test',
    cookie: 'employee=b', range: 'bytes=0-1',
  }
  const [a] = await Promise.all([get('/assets/abc', headers), get('/api/remote?a=2')])
  assert.equal(a.status, 206)
  assert.equal(a.data, 'ab')
  assert.equal(a.headers['content-range'], 'bytes 0-1/8')
  assert.equal(a.headers['cache-control'], 'private, no-store')
  assert.equal(a.headers['set-cookie'], undefined)
  assert.equal(a.headers['x-hidden'], undefined)
  assert.ok(a.headers['x-request-id'])
  assert.equal(state.exchanges, 1)
  await get('/', { 'x-test-session': 'b' })
  await get('/')
  assert.deepEqual(received.map(req => req.headers.cookie), [cookie(1), cookie(1), cookie(2), cookie(1)])
  const asset = received.find(req => req.url === '/assets/abc')
  assert.equal(asset?.headers.host, authority)
  assert.equal(asset?.headers.origin, origin)
  assert.equal(asset?.headers.range, 'bytes=0-1')
  for (const name of ['authorization', 'x-employee-id', 'forwarded', 'x-forwarded-for', 'x-test-session']) {
    assert.equal(asset?.headers[name], undefined)
  }
})

test('不允许浏览器换令牌、指定其他来源或转接目的地，失效登录不能触达上游', async t => {
  const { get, state, invalid } = await fixture(t)
  for (const path of ['/connect', '/x/../connect', '/%63onnect', '/?token=x', '/?%74oken=x', '//bad.invalid/']) {
    const response = await get(path)
    assert.equal(response.status, 403)
    assert.equal(JSON.parse(response.data).code, 40301)
  }
  assert.equal((await get('/', { host: 'localhost:9999' })).status, 403)
  assert.equal((await get('/', { origin: 'http://localhost:9999' })).status, 403)
  invalid.add('a')
  const blocked = await get('/')
  assert.equal(blocked.status, 401)
  assert.equal(JSON.parse(blocked.data).code, 40101)
  assert.equal(state.exchanges, 0)
})

test('凭证只能由本机精确来源和 rc.4 令牌组成，拒绝时只返回安全的 JSON', async t => {
  const { state, get, received } = await fixture(t)
  for (const link of [launch + '&extra=1', launch.replace('localhost', '127.0.0.1'), origin + '/?token=short']) {
    state.launch = link
    const response = await get('/')
    assert.equal(response.status, 503)
    assert.equal(JSON.parse(response.data).code, 50301)
    assert.equal(JSON.parse(response.data).data, null)
    assert.doesNotMatch(response.data, /token|run\/relay/u)
  }
  assert.equal(received.length, 0)
  state.launch = launch
  state.nativeCookie = () => 'dsh-auth-bad=v1.wrong.invalid'
  assert.equal((await get('/')).status, 503)
  assert.equal(received.length, 0)
  state.nativeCookie = cookie
  assert.equal((await get('/')).status, 200)
})

test('上游不得通过跳转泄露启动链接，认证检查出错时拒绝转发', async t => {
  const { state, get, received } = await fixture(t)
  state.serve = (_, res) => { res.writeHead(302, { location: launch }).end() }
  const blocked = await get('/')
  assert.equal(blocked.status, 503)
  assert.equal(blocked.headers.location, undefined)
  assert.doesNotMatch(blocked.data, /token/u)
  state.valid = async () => { throw Error('private database error') }
  const failed = await get('/')
  assert.equal(failed.status, 503)
  assert.doesNotMatch(failed.data, /private/u)
  assert.equal(received.length, 1)
})

test('上游拒绝旧 Cookie 时仅对只读请求刷新一次，写操作保留原文且绝不重放', async t => {
  const { get, received, state } = await fixture(t)
  let posted = ''
  state.serve = (req, res) => {
    if (req.method === 'POST') {
      req.setEncoding('utf8').on('data', chunk => { posted += chunk })
      req.on('end', () => res.writeHead(401).end('private'))
    } else res.writeHead(req.headers.cookie === cookie(1) ? 401 : 200).end('read')
  }
  assert.equal((await get('/')).data, 'read')
  assert.equal(state.exchanges, 2)
  const rejected = await get('/api/remote', { 'content-type': 'application/json' }, '{"text":"测试"}')
  assert.equal(rejected.status, 503)
  assert.doesNotMatch(rejected.data, /private/u)
  assert.equal(posted, '{"text":"测试"}')
  assert.equal(received.filter(req => req.method === 'POST').length, 1)
  assert.equal((await get('/')).status, 200)
  assert.equal(state.exchanges, 3)
  state.serve = (_, res) => { res.writeHead(401).end() }
  assert.equal((await get('/')).status, 503)
  assert.equal(state.exchanges, 4)
})

test('撤销清除内存凭证并拦截尚未送达的响应，不影响其他会话', async t => {
  const { get, received, relay, state, invalid } = await fixture(t)
  await get('/', { 'x-test-session': 'b' })
  const waiting = Promise.withResolvers<void>()
  state.serve = (req, res) => {
    if (req.url === '/wait') waiting.resolve()
    else res.end('ok')
  }
  const pending = get('/wait')
  await waiting.promise
  invalid.add('a')
  relay.revoke('a')
  assert.equal((await pending).status, 401)
  assert.equal((await get('/', { 'x-test-session': 'b' })).status, 200)
  assert.equal(received.at(-1)?.headers.cookie, cookie(1))
})

test('身份检查尚未返回时也能立即退出，不进行登录交换', { timeout: 2000 }, async t => {
  const { state, relay, get } = await fixture(t)
  const started = Promise.withResolvers<void>()
  const check = Promise.withResolvers<boolean>()
  state.valid = () => {
    started.resolve()
    return check.promise
  }
  const pending = get('/')
  await started.promise
  relay.revoke('a')
  assert.equal((await pending).status, 401)
  check.resolve(true)
  assert.equal(state.exchanges, 0)
})

const opening = [
  'GET /api/remote.mux HTTP/1.1', 'Host: ' + authority, 'Origin: ' + origin, 'Connection: Upgrade',
  'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
  'Cookie: browser=private', 'X-User-Id: forged', '', '',
].join('\r\n')

test('WebSocket 拒绝不同来源的握手，仅对明确的 401 刷新一次，握手失败不返回原生凭证', { timeout: 5000 }, async t => {
  const { front, upstream, state } = await fixture(t)
  const handshake = async (request: string) => {
    const browser = net.createConnection(front)
    browser.write(request)
    let data = ''
    for await (const chunk of browser) data += chunk
    return data
  }
  const denied = await handshake(opening.replace(origin, 'http://localhost:18681'))
  assert.match(denied, /^HTTP\/1.1 403/u)
  assert.equal(state.exchanges, 0)
  let calls = 0
  upstream.on('upgrade', (_, socket) => {
    calls++
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nSet-Cookie: private=value\r\n\r\n')
  })
  const failed = await handshake(opening)
  assert.match(failed, /^HTTP\/1.1 503/u)
  assert.match(failed, /"code":50301/u)
  assert.doesNotMatch(failed, /private=value/u)
  assert.equal(state.exchanges, 2)
  assert.equal(calls, 2)
})

test('WebSocket 握手过滤双方 Cookie，首帧保序，退出立即断开两端', { timeout: 5000 }, async t => {
  const { front, upstream, relay } = await fixture(t)
  const closed = Promise.withResolvers<void>()
  upstream.on('upgrade', (req, socket, head) => {
    assert.equal(req.headers.cookie, cookie(1))
    assert.equal(req.headers.origin, origin)
    assert.equal(req.headers.host, authority)
    assert.equal(req.headers['x-user-id'], undefined)
    socket.once('close', () => closed.resolve())
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'
      + 'Sec-WebSocket-Accept: synthetic\r\nSet-Cookie: private=hidden\r\n\r\nfirst')
    if (head.length) socket.write(head)
    socket.pipe(socket)
  })
  const browser = net.createConnection(front)
  const disconnected = once(browser, 'close')
  let data = ''
  const echoed = Promise.withResolvers<void>()
  browser.on('data', chunk => {
    data += chunk
    if (data.endsWith('firsttail')) echoed.resolve()
  })
  browser.write(opening + 'tail')
  await echoed.promise
  assert.match(data, /^HTTP\/1.1 101/u)
  assert.doesNotMatch(data, /cookie|hidden/iu)
  relay.revoke('a')
  await Promise.all([disconnected, closed.promise])
})

for (const direction of ['浏览器', '上游']) {
  test('会话失效后拦截来自' + direction + '的 WebSocket 数据', { timeout: 5000 }, async t => {
    const { front, upstream, invalid } = await fixture(t)
    let content = ''
    const peer = Promise.withResolvers<net.Socket>()
    upstream.on('upgrade', (_, socket) => {
      assert.ok(socket instanceof net.Socket)
      peer.resolve(socket)
      socket.on('data', chunk => { content += chunk })
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'
        + 'Sec-WebSocket-Accept: synthetic\r\n\r\n')
    })
    const browser = net.createConnection(front)
    const disconnected = once(browser, 'close')
    browser.write(opening)
    await once(browser, 'data')
    browser.on('data', chunk => { content += chunk })
    invalid.add('a')
    const sender = direction === '浏览器' ? browser : await peer.promise
    sender.write(randomUUID())
    await disconnected
    assert.equal(content, '')
  })
}
