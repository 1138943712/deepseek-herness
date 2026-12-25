import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http, { type IncomingMessage, type OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { type Duplex, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Reason } from '../../packages/contracts/enums.ts'

/** 入口已核验员工和实例。valid 仅复查，不因推送或定时检查延长登录。 */
export interface RelaySession {
  id: string
  valid(): Promise<boolean>
}

type Browser = ServerResponse | Duplex
type Reply = { response: IncomingMessage, upgrade?: { socket: Duplex, head: Buffer } }
interface Login {
  cookie?: Promise<string>
  lifetime: AbortController
  connections: Set<() => void>
  idle?: NodeJS.Timeout
}

const denied = { status: 403, code: Reason.Forbidden, message: '无权访问此入口。' }
const expired = { status: 401, code: Reason.Unauthenticated, message: '登录已失效，请重新登录。' }
const unavailable = { status: 503, code: Reason.Unavailable, message: '工作区暂不可用，请先核对原操作。' }
const noStore = 'private, no-store'

function fail(client: Browser, issue: typeof denied | typeof expired | typeof unavailable) {
  if (client.destroyed || client.writableEnded) return
  const { status, code, message } = issue
  const body = JSON.stringify({ code, data: null, message })
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': noStore,
    'X-Request-Id': String(client instanceof ServerResponse && client.getHeader('x-request-id') || randomUUID()),
    Connection: 'close',
  }
  if (client instanceof ServerResponse) {
    if (client.headersSent) client.destroy()
    else client.writeHead(status, headers).end(body)
  } else {
    const lines = Object.entries(headers).map(([key, value]) => key + ': ' + value)
    client.end(['HTTP/1.1 ' + status + ' ' + http.STATUS_CODES[status], ...lines, '', body].join('\r\n'))
  }
}

function allowed(req: IncomingMessage, base: URL, upgrade: boolean): boolean {
  const path = req.url ?? ''
  if (req.headers.host !== base.host || !path.startsWith('/') || path.startsWith('//')
    || path.includes('\\') || path.includes('#') || req.headers['sec-fetch-site'] === 'cross-site'
    || (req.headers.origin !== undefined && req.headers.origin !== base.origin)) return false
  if (upgrade && (req.headers.origin !== base.origin || req.method !== 'GET'
    || req.headers.upgrade?.toLowerCase() !== 'websocket')) return false
  if ((req.method === 'GET' || req.method === 'HEAD')
    && (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0)) return false
  try {
    const url = new URL(path, base)
    const decoded = new URL(decodeURIComponent(url.pathname), base)
    return decoded.origin === base.origin && !/^\/+connect(?:\/|$)/iu.test(decoded.pathname)
      && !Array.from(url.searchParams.keys()).some(name => name.toLowerCase() === 'token')
  } catch {
    return false
  }
}

// 仅复制原生协议使用的字段，浏览器 Cookie、自报身份、代理链和连接控制字段均不透传。
const inputHeaders = [
  'origin', 'accept', 'accept-encoding', 'accept-language', 'user-agent', 'range', 'if-range',
  'content-type', 'content-length', 'content-encoding', 'content-range', 'if-match', 'if-unmodified-since',
  'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-ch-ua', 'sec-ch-ua-platform', 'sec-ch-ua-mobile',
]
const handshakeHeaders = ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']

export function upstreamHeaders(req: IncomingMessage, host: string, cookie: string, upgrade: boolean) {
  const headers: OutgoingHttpHeaders = { host, cookie }
  for (const name of upgrade ? [...inputHeaders, ...handshakeHeaders] : inputHeaders) {
    const value = req.headers[name]
    if (value !== undefined) headers[name] = value
  }
  if (upgrade) Object.assign(headers, { connection: 'Upgrade', upgrade: 'websocket' })
  return headers
}

export function downstreamHeaders(response: IncomingMessage, base: URL): OutgoingHttpHeaders {
  const drop = new Set([
    'set-cookie', 'set-cookie2', 'cache-control', 'expires', 'connection', 'keep-alive', 'transfer-encoding',
    'upgrade', 'te', 'trailer', 'proxy-authenticate', 'proxy-authorization', 'x-request-id',
    ...(response.headers.connection ?? '').toLowerCase().split(',').map(name => name.trim()),
  ])
  const headers: OutgoingHttpHeaders = { 'cache-control': noStore }
  for (const [name, value] of Object.entries(response.headers)) {
    if (!drop.has(name)) headers[name] = value
  }
  if (response.headers.location) {
    const location = new URL(response.headers.location, base)
    if (location.origin !== base.origin || location.searchParams.has('token')) throw unavailable
  }
  return headers
}

/** 在调用方选定的私有套接字上建立独立连接。禁止环境代理、跳转和隐式重放。 */
export function send(path: string, headers: OutgoingHttpHeaders, signal: AbortSignal, req?: IncomingMessage,
  socketPath = '/run/relay/web.sock', body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = http.request({
      socketPath, agent: false, path, headers, signal, method: req?.method ?? 'GET',
    })
    outgoing.setTimeout(req ? 60_000 : 5_000, () => outgoing.destroy(new Error('工作区响应超时')))
    outgoing.once('error', reject)
    outgoing.once('response', response => {
      response.once('error', () => outgoing.destroy())
      resolve({ response })
    })
    outgoing.once('upgrade', (response, socket, head) => {
      socket.setTimeout(0)
      socket.pause()
      socket.once('error', () => socket.destroy())
      resolve({ response, upgrade: { socket, head } })
    })
    if (body !== undefined) outgoing.end(body)
    else if (req && req.method !== 'GET' && req.method !== 'HEAD') req.pipe(outgoing)
    else outgoing.end()
  })
}

async function exchange(base: URL, signal: AbortSignal): Promise<string> {
  // rc.4 使用 32 字节的无填充 base64url 令牌，只能在本实例根路径换取浏览器凭证。
  const link = fs.readFileSync('/run/relay/launch.url', 'utf8')
  const prefix = base.origin + '/?token='
  const token = link.slice(prefix.length)
  if (!link.startsWith(prefix) || !/^[\w-]{43}$/u.test(token)
    || Buffer.from(token, 'base64url').toString('base64url') !== token) throw unavailable
  const { response, upgrade } = await send(link.slice(base.origin.length), { host: base.host }, signal)
  upgrade?.socket.destroy()
  response.destroy()
  if (response.statusCode !== 303 || response.headers.location !== './') throw unavailable
  const name = 'dsh-auth-' + createHash('sha256').update(base.host).digest('base64url') + '='
  const cookies = (response.headers['set-cookie'] ?? []).map(line => line.split(';', 1)[0])
    .filter(pair => pair.startsWith(name))
  if (cookies.length !== 1 || !/^v1\.[\w-]+\.[\w-]{43}$/u.test(cookies[0].slice(name.length))) throw unavailable
  return cookies[0]
}

async function stillValid(session: RelaySession, signal: AbortSignal) {
  signal.throwIfAborted()
  const abort = Promise.withResolvers<never>()
  const cancel = () => abort.reject(unavailable)
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 5_000).unref()
  try {
    return await Promise.race([session.valid(), abort.promise])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

function verifyChunks(check: () => Promise<void>) {
  // 每个方向各自排队，复查结束后才放行数据，保留流的背压和原有帧顺序。
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      check().then(() => done(null, chunk), () => done(new Error('会话复查失败')))
    },
  })
}

export function handshake(response: IncomingMessage) {
  const headers = response.headers
  if (response.statusCode !== 101 || headers.upgrade?.toLowerCase() !== 'websocket' || !headers['sec-websocket-accept']) {
    throw unavailable
  }
  const lines = ['HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: websocket', 'Cache-Control: ' + noStore]
  for (const name of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
    if (headers[name]) lines.push(name + ': ' + headers[name])
  }
  return lines.join('\r\n') + '\r\n\r\n'
}

/** 每个工作区只创建一次。调用方先完成企业鉴权和 CSRF 检查，注销时同步调用 revoke。 */
export function createRelay(origin: string) {
  const base = new URL(origin)
  if (base.origin !== origin || base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname)) {
    throw Error('工作区来源必须是本机 HTTP 地址')
  }
  const logins = new Map<string, Login>()
  function revoke(id: string) {
    const login = logins.get(id)
    if (!login) return
    logins.delete(id)
    clearTimeout(login.idle)
    login.lifetime.abort()
    login.cookie = undefined
    for (const stop of login.connections) stop()
  }

  async function forward(req: IncomingMessage, client: Browser, session: RelaySession, head?: Buffer) {
    if (!session.id || !allowed(req, base, head !== undefined)) return fail(client, denied)
    const login: Login = logins.get(session.id) ?? { lifetime: new AbortController(), connections: new Set() }
    logins.set(session.id, login)
    clearTimeout(login.idle)
    const controller = new AbortController()
    const { signal } = controller
    let reply: Reply | undefined
    let upgraded = false
    const stop = () => {
      controller.abort()
      reply?.response.destroy()
      reply?.upgrade?.socket.destroy()
      if (upgraded || client instanceof ServerResponse && client.headersSent) client.destroy()
    }
    login.connections.add(stop)
    client.once('close', stop)
    client.once('error', stop)
    req.once('error', stop)
    const check = async () => {
      if (!await stillValid(session, signal)) {
        if (logins.get(session.id) === login) revoke(session.id)
        throw expired
      }
      signal.throwIfAborted()
    }
    // 即使连接空闲也要处理账号停用。主动注销由 revoke 立即中断所有在途连接。
    let checking = false
    const timer = setInterval(() => {
      if (checking) return
      checking = true
      check().catch(stop).finally(() => { checking = false })
    }, 5_000).unref()
    try {
      if (!login.cookie) await check()
      for (let attempt = 0; attempt < 2; attempt++) {
        // 同一登录下并发加载的资源共用一次交换，过时的 401 不能覆盖已刷新的 Cookie。
        const cookie = login.cookie ??= exchange(base, login.lifetime.signal).catch(error => {
          login.cookie = undefined
          throw error
        })
        const headers = upstreamHeaders(req, base.host, await cookie, head !== undefined)
        await check()
        reply = await send(req.url ?? '/', headers, signal, req)
        await check()
        if (reply.response.statusCode !== 401) break
        reply.response.destroy()
        if (login.cookie === cookie) login.cookie = undefined
        // 写请求可能已经被处理，不能补发。下一次独立请求会重新换取凭证。
        if (attempt || (req.method !== 'GET' && req.method !== 'HEAD')) throw unavailable
      }
      if (!reply) throw unavailable
      if (client instanceof ServerResponse) {
        if (reply.upgrade) throw unavailable
        if (!client.hasHeader('x-request-id')) client.setHeader('x-request-id', randomUUID())
        client.writeHead(reply.response.statusCode ?? 503, downstreamHeaders(reply.response, base))
        await pipeline(reply.response, client, { signal })
      } else {
        const peer = reply.upgrade
        if (!peer || !head) throw unavailable
        client.write(handshake(reply.response))
        upgraded = true
        if (head.length) client.unshift(head)
        if (peer.head.length) peer.socket.unshift(peer.head)
        await Promise.all([
          pipeline(client, verifyChunks(check), peer.socket, { signal }),
          pipeline(peer.socket, verifyChunks(check), client, { signal }),
        ])
      }
    } catch {
      stop()
      if (!upgraded) fail(client, login.lifetime.signal.aborted ? expired : unavailable)
    } finally {
      clearInterval(timer)
      login.connections.delete(stop)
      client.off('close', stop)
      client.off('error', stop)
      req.off('error', stop)
      if (upgraded) stop()
      if (logins.get(session.id) === login && login.connections.size === 0) {
        login.idle = setTimeout(() => revoke(session.id), 30 * 60_000).unref()
      }
    }
  }

  return {
    http(req: IncomingMessage, res: ServerResponse, session: RelaySession) {
      return forward(req, res, session)
    },
    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, session: RelaySession) {
      socket.pause()
      return forward(req, socket, session, head)
    },
    revoke,
  }
}
