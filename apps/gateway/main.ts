import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { authPaths } from '../../packages/contracts/session.ts'
import { handleAssets } from './assets.ts'
import { memoryRequest } from './memory-api.ts'
import { readDeepSeek } from './deepseek.ts'
import { serveMemory } from './memory-bridge.ts'
import { imageApi } from './image-api.ts'
import { startImages } from './image-runner.ts'
import { createAuth } from './auth.ts'
import { portal } from './portal.ts'
import { createRelay } from './relay.ts'
import { createStore, Rejected } from './store.ts'
import { startReports } from '../pilot/monitor.ts'
import { jobSnapshot, observe, recordCode } from './monitor.ts'

const slot = process.env.PILOT_SLOT
if (slot !== 'a' && slot !== 'b') throw Error('工作区未绑定')
const host = slot === 'a' ? '127.0.0.1:18681' : 'localhost:18682'
const origin = 'http://' + host
const db = createStore(slot === 'a' ? BindingSlot.A : BindingSlot.B)
const relay = createRelay(origin)
const auth = createAuth(slot, db, relay.revoke)
const keys = readDeepSeek()
const page = portal(slot,!!keys.chat)
const prefix = '/api/v1/'
const images = imageApi(db,startImages(db))

function location(req: IncomingMessage) {
  const path = req.url ?? ''
  if (req.headers.host !== host || !path.startsWith('/') || path.startsWith('//') || /[\\#]/.test(path)
    || req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== origin)
    || (!['GET','HEAD'].includes(req.method ?? '') && req.headers.origin !== origin)) {
    throw new Rejected(Reason.Forbidden)
  }
  const url = new URL(path,origin)
  if (url.origin !== origin || url.searchParams.has('token')) throw new Rejected(Reason.Forbidden)
  return url
}

function reply(res: ServerResponse, data: unknown, message: string, code = 200) {
  recordCode(res, code)
  const status = code === 200 ? code : Math.floor(code/100)
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' })
    .end(JSON.stringify({code,data,message}))
}

async function serve(req: IncomingMessage, res: ServerResponse, requestId: string) {
  res.setHeader('X-Request-Id',requestId)
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  const url = location(req)
  const path = url.pathname
  if (req.method === 'GET' && path === '/portal') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'")
    res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' }).end(page)
    return
  }
  const api = path.startsWith(prefix)
  const session = await auth.read(req, path !== authPaths.session)
  if (api && [authPaths.session,authPaths.login,authPaths.logout].some(x => path === x) && url.search) {
    throw new Rejected(Reason.InvalidField)
  }
  if (path === authPaths.session && req.method === 'GET') return reply(res,auth.describe(req,res,session),'已检查登录状态')
  if (path === authPaths.login && req.method === 'POST') {
    auth.requireCsrf(req, session)
    await auth.login(req,res,requestId)
    return reply(res,null,'登录成功')
  }
  if (!session) throw new Rejected()
  if (!api) {
    // 原生接口保持 Harness 的协议，企业路由仅在 /api/v1 下提供。
    if (/^\/api\/v[0-9]+(?:\/|$)/.test(path)) throw new Rejected(Reason.NotFound)
    return relay.http(req,res,session)
  }
  if (req.method !== 'GET') auth.requireCsrf(req,session)
  if (/^\/api\/v1\/image-tasks(?:\/|$)/.test(path)) {
    if (!await session.valid()) throw new Rejected()
    return images.handle(req,res,url,session)
  }
  if (/^\/api\/v1\/memories(?:\/|$)/.test(path)) {
    const result=await memoryRequest(req,url,db,session,requestId)
    return reply(res,result.data,result.message)
  }
  if (path === authPaths.logout && req.method === 'POST') {
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) throw new Rejected(Reason.InvalidField)
    await auth.logout(session,res,requestId)
    return reply(res,null,'已退出登录')
  }
  if (/^\/api\/v1\/(?:assets|files)(?:\/|$)/.test(path)) {
    return handleAssets(req,res,url,{
      employeeId:session.employeeId,requestId,
      transaction: async run => {
        if (!await session.valid()) throw new Rejected()
        return db.transaction(session,run)
      },
    })
  }
  throw new Rejected(Reason.NotFound)
}

const hints: Record<number,string> = {
  [Reason.InvalidField]:'请检查提交的字段',
  [Reason.Unauthenticated]:'登录无效，请检查账号和密码后重新登录',
  [Reason.Forbidden]:'无权访问此入口',
  [Reason.NotFound]:'找不到该内容',
  [Reason.StaleVersion]:'记忆已变化，请刷新后核对最新版本',
  [Reason.TooFrequent]:'操作过于频繁，请稍后再试',
  [Reason.Unavailable]:'服务暂不可用，请核对原操作',
}
const server = createServer({requestTimeout:30000, headersTimeout:10000}, (req,res) => {
  observe(req, res)
  const id = randomUUID()
  void serve(req,res,id).catch((error:unknown) => {
    const code = error instanceof Rejected ? error.code : Reason.Unavailable
    if (code === Reason.Unavailable) console.error('入口请求异常',id)
    req.resume()
    if (res.headersSent) res.destroy()
    else reply(res,null,hints[code] ?? '操作失败',code)
  })
})
server.on('upgrade',(req,socket,head) => {
  socket.on('error',() => socket.destroy())
  void (async () => {
    const url = location(req)
    if (req.headers.origin !== origin || url.pathname.startsWith(prefix)) throw new Rejected()
    const session = await auth.read(req,true)
    if (!session) throw new Rejected()
    await relay.upgrade(req,socket,head,session)
  })().catch(() => socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'))
})
await db.current()
startReports('gateway', () => jobSnapshot(db))
serveMemory(db,images,keys)
server.listen(8080,'0.0.0.0',()=>console.log('本机企业入口已就绪',slot))
