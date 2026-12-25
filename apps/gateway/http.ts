import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { Reason } from '../../packages/contracts/enums.ts'
import { authPaths, pilotOrigin } from '../../packages/contracts/session.ts'
import { observe, recordCode } from './monitor.ts'
import { Rejected } from './store.ts'

export const host = new URL(pilotOrigin).host
export const prefix = '/api/v1/'

/** 入口和内部服务均核对固定来源。服务地址与数据库身份由服务端决定。 */
function location(req: IncomingMessage, base: URL) {
  const path = req.url ?? ''
  if (req.headers.host !== base.host || !path.startsWith('/') || path.startsWith('//') || /[\\#]/.test(path)
    || req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== base.origin)
    || (!['GET','HEAD'].includes(req.method ?? '') && req.headers.origin !== base.origin)) {
    throw new Rejected(Reason.Forbidden)
  }
  const url = new URL(path, base)
  if (url.origin !== base.origin || Array.from(url.searchParams.keys()).some(name => name.toLowerCase() === 'token')) {
    throw new Rejected(Reason.Forbidden)
  }
  if (Object.values(authPaths).some(path => path === url.pathname) && url.search) throw new Rejected(Reason.InvalidField)
  if (['GET', 'HEAD'].includes(req.method ?? '') && (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0))) {
    throw new Rejected(Reason.InvalidField)
  }
  return url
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

export function reply(res: ServerResponse, data: unknown, message: string, code = 200) {
  recordCode(res, code)
  const status = code === 200 ? code : Math.floor(code/100)
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' })
    .end(JSON.stringify({code,data,message}))
}

type Serve = (req: IncomingMessage, res: ServerResponse, url: URL, id: string) => Promise<void>
type Upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => Promise<void>

export function createGateway(serve: Serve, upgrade: Upgrade, origin = pilotOrigin) {
  const base = new URL(origin)
  const server = createServer({requestTimeout:30000, headersTimeout:10000}, (req,res) => {
    observe(req, res)
    const id = randomUUID()
    res.setHeader('X-Request-Id',id)
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    void (async () => serve(req,res,location(req,base),id))().catch((error:unknown) => {
      const code = error instanceof Rejected ? error.code : Reason.Unavailable
      if (code === Reason.Unavailable) console.error('入口请求异常',id)
      req.resume()
      if (res.headersSent) res.destroy()
      else reply(res,null,hints[code] ?? '操作失败',code)
    })
  })
  server.on('upgrade',(req,socket,head) => {
    socket.pause()
    socket.on('error',() => socket.destroy())
    void (async () => {
      const url = location(req,base)
      if (req.headers.origin !== base.origin || url.pathname.startsWith(prefix)
        || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') throw new Rejected()
      await upgrade(req, socket, head)
    })().catch(() => socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'))
  })
  return server
}
