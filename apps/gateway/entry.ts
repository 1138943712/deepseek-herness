import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Reason } from '../../packages/contracts/enums.ts'
import { agentSettingsPath } from '../../packages/contracts/agent-settings.ts'
import { adminSessions, adminStore, type AdminStore } from './agent-settings.ts'
import { adminPanel } from './agent-settings-panel.ts'
import { accounts, authPaths, lanOrigin, pilotOrigin, type Slot } from '../../packages/contracts/session.ts'
import { challenge, cookie, describeVisitor, expireCookie, lifetime, readLogin, sid } from './auth.ts'
import { createGateway, host, reply } from './http.ts'
import { portal } from './portal.ts'
import { downstreamHeaders, handshake, send, upstreamHeaders } from './relay.ts'
import { Rejected } from './store.ts'

const base = new URL(pilotOrigin)
const page = portal()
const sockets = { a: '/run/entry/a/entry.sock', b: '/run/entry/b/entry.sock' }

/** 仅在账号对应的工作区完成密码与员工绑定校验后登记路由。每次访问由该工作区重新验证会话。 */
export function createPortalServer(paths: Record<Slot, string> = sockets, origin = pilotOrigin, settings?:AdminStore) {
  // 两个监听器使用不同的端口和会话表。即使误传入管理配置，局域网监听也不注册管理入口。
  const admin = origin === pilotOrigin && settings ? adminSessions(settings) : undefined
  const routes = new Map<string, { slot: Slot; expires: number }>()
  const signingIn = new Set<string>()
  const timer = setInterval(() => {
    admin?.sweep()
    for (const [id, route] of routes) if (Date.now() >= route.expires) routes.delete(id)
  }, 60_000).unref()

  function routeFor(req: IncomingMessage) {
    const id = cookie(req, sid)
    const route = routes.get(id)
    if (!route || Date.now() >= route.expires) return
    return { id, slot: route.slot }
  }

  // 外部 Host、Origin 已由当前监听器校验。内部 Web 只信任固定的回环来源。
  function workspaceHeaders(req: IncomingMessage, sessionId: string, upgrade: boolean) {
    const headers = upstreamHeaders(req, host, sid + '=' + sessionId, upgrade)
    if (headers.origin !== undefined) headers.origin = pilotOrigin
    return headers
  }

  function visitor(req: IncomingMessage, res: ServerResponse) {
    const info = describeVisitor(req, res)
    if (cookie(req, sid)) res.appendHeader('Set-Cookie', expireCookie(sid))
    reply(res, info, '已检查登录状态')
  }

  async function login(req: IncomingMessage, res: ServerResponse, id: string) {
    const form = await readLogin(req)
    if (!form) throw new Rejected(Reason.InvalidField)
    const token = cookie(req, challenge)
    if (!token || req.headers['x-csrf-token'] !== token || routeFor(req) || admin?.current(req)) throw new Rejected(Reason.Forbidden)
    if (admin && form.username === 'admin') return admin.login(form.password,res,id)
    if (signingIn.has(token)) throw new Rejected(Reason.TooFrequent)
    const slot = (['a', 'b'] as const).find(key => accounts[key] === form.username)
    if (!slot) throw new Rejected()
    signingIn.add(token)
    try {
      // 只重建已校验的两个字段，禁止转发浏览器自报身份、旧会话或任意上游地址。
      const body = JSON.stringify(form)
      const headers = {
        host, origin: pilotOrigin, cookie: challenge + '=' + token, 'x-csrf-token': token,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
      }
      const { response } = await send(authPaths.login, headers, AbortSignal.timeout(15_000), req, paths[slot], body)
      const status = response.statusCode
      response.resume()
      if (status === 401) throw new Rejected()
      if (status === 429) throw new Rejected(Reason.TooFrequent)
      if (status === 403) throw new Rejected(Reason.Forbidden)
      const issued = response.headers['set-cookie']?.[0]
      const id = issued?.match(/^pilot_sid=([A-Za-z0-9_-]{43}); HttpOnly; Path=\/; SameSite=Strict$/u)?.[1]
      if (status !== 200 || !id || !issued || routes.has(id) || res.destroyed) throw new Rejected(Reason.Unavailable)
      routes.set(id, { slot, expires: Date.now() + lifetime })
      res.setHeader('Set-Cookie', [issued, expireCookie(challenge)])
      reply(res, null, '登录成功')
    } finally {
      signingIn.delete(token)
    }
  }

  async function serve(req: IncomingMessage, res: ServerResponse, url: URL, id: string) {
    const path = url.pathname
    const manager = admin?.current(req)
    if (req.method === 'GET' && path === '/portal') {
      const framePolicy = manager ? "'none'" : "'self'"
      res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-src ${framePolicy}; base-uri 'none'; form-action 'self'; frame-ancestors ${framePolicy}`)
      res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' }).end(manager ? adminPanel() : page)
      return
    }
    if (path === authPaths.login && req.method === 'POST') return login(req, res,id)
    if (manager && admin) return admin.handle(req,res,url,id,manager)
    const session = routeFor(req)
    const checking = path === authPaths.session && req.method === 'GET'
    if (!session) {
      if (checking) return visitor(req, res)
      throw new Rejected()
    }
    if (path === agentSettingsPath || path.startsWith(agentSettingsPath+'/')) throw new Rejected(Reason.Forbidden)
    const headers = workspaceHeaders(req, session.id, false)
    if(path==='/api/v1/agent-tools/mcp' && req.headers['mcp-protocol-version'])
      headers['mcp-protocol-version']=req.headers['mcp-protocol-version']
    if (req.headers['x-csrf-token']) headers['x-csrf-token'] = req.headers['x-csrf-token']
    const abort = new AbortController()
    res.once('close', () => { if (!res.writableFinished) abort.abort() })
    const { response } = await send(req.url ?? '/', headers, abort.signal, req, paths[session.slot])
    const logout = path === authPaths.logout && req.method === 'POST' && response.statusCode === 200
    if (response.statusCode === 401 || logout) {
      routes.delete(session.id)
      if (checking) {
        response.resume()
        return visitor(req, res)
      }
      res.setHeader('Set-Cookie', expireCookie(sid))
    } else if (!routes.has(session.id)) {
      response.destroy()
      throw new Rejected()
    }
    const upstreamId = response.headers['x-request-id']
    if (typeof upstreamId === 'string' && /^[0-9a-f-]{36}$/u.test(upstreamId)) res.setHeader('X-Request-Id', upstreamId)
    const output = downstreamHeaders(response, base)
    if (origin !== pilotOrigin && response.headers.location) {
      const target = new URL(response.headers.location, base)
      output.location = origin + target.pathname + target.search + target.hash
    }
    res.writeHead(response.statusCode ?? 503, output)
    await pipeline(response, res, { signal: abort.signal })
  }

  async function upgrade(req: IncomingMessage, client: Duplex, head: Buffer) {
    const session = routeFor(req)
    if (!session) throw new Rejected()
    const abort = new AbortController()
    client.once('close', () => abort.abort())
    const headers = workspaceHeaders(req, session.id, true)
    const { response, upgrade: peer } = await send(req.url ?? '/', headers, abort.signal, req, paths[session.slot])
    if (!peer) {
      response.destroy()
      throw new Rejected()
    }
    try {
      if (!routes.has(session.id)) throw new Rejected()
      client.write(handshake(response))
      if (head.length) client.unshift(head)
      if (peer.head.length) peer.socket.unshift(peer.head)
      // 工作区中继逐帧复核授权，注销或停用时会关闭上游连接。
      await Promise.all([pipeline(client, peer.socket), pipeline(peer.socket, client)])
    } finally {
      peer.socket.destroy()
    }
  }

  const server = createGateway(serve, upgrade, origin)
  server.on('close', () => {
    clearInterval(timer)
    void admin?.close().catch(()=>console.error('管理连接池关闭异常'))
  })
  return server
}

if (import.meta.main) {
  const lan = lanOrigin(process.env.PILOT_LAN_IP)
  createPortalServer(sockets,pilotOrigin,adminStore()).listen(8080, '0.0.0.0', () => console.log('本机统一登录入口已就绪'))
  if (lan) {
    // 两个来源共享工作区，登录会话各自生成，不能在两个来源之间复用。
    createPortalServer(sockets, lan).listen(8081, '0.0.0.0', () => console.log('局域网登录入口已就绪'))
  }
}
