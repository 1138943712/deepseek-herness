import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { type IncomingMessage, type ServerResponse } from 'node:http'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'
import { accounts, loginFields, type SessionData, type Slot } from '../../packages/contracts/session.ts'
import { type Binding, type Store, Rejected } from './store.ts'

const nonce = () => randomBytes(32).toString('base64url')
const idle = 30 * 60_000
export const lifetime = 8 * 60 * 60_000
const cookieBase = '; HttpOnly; Path=/; SameSite=Strict'
export const sid = 'pilot_sid'
export const challenge = 'pilot_csrf'
interface Login extends Binding {
  id: string
  csrf: string
  expires: number
  lastUsed: number
  valid(): Promise<boolean>
}

export function cookie(req: IncomingMessage, key: string) {
  const parts = req.headers.cookie?.split(';').map(x => x.trim()).filter(x => x.startsWith(key + '=')) ?? []
  if (parts.length !== 1) return ''
  const value = parts[0].slice(key.length + 1)
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : ''
}

export async function verifyPassword(password: string, stored: string) {
  if (!/^[0-9a-f]{32}\.[0-9a-f]{128}$/.test(stored)) throw new Error('登录配置损坏')
  const [salt, expected] = stored.split('.')
  const key = await new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (error, derived) => error ? reject(error) : resolve(derived)))
  return timingSafeEqual(key, Buffer.from(expected,'hex'))
}

export async function readLogin(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Rejected(Reason.InvalidField)
  let body = ''
  req.setEncoding('utf8')
  for await (const part of req.iterator({destroyOnReturn:false})) {
    body += part
    if (body.length > 2048) throw new Rejected(Reason.InvalidField)
  }
  try { return loginFields(JSON.parse(body)) } catch { return null }
}

export function describeVisitor(req: IncomingMessage, res: ServerResponse): SessionData {
  const csrf = cookie(req, challenge) || nonce()
  res.setHeader('Set-Cookie', challenge + '=' + csrf + cookieBase)
  return { csrf, username: null }
}

export function expireCookie(name: string) {
  return name + '=; Max-Age=0' + cookieBase
}

export function createAuth(slot: Slot, db: Store, disconnect: (id: string) => void) {
  const username = accounts[slot]
  const password = readFileSync('/run/secrets/login_' + slot,'utf8').trim()
  const sessions = new Map<string,Login>()
  const attempts: number[] = []
  let checking = false
  function revoke(id: string) {
    sessions.delete(id)
    disconnect(id)
  }
  const live = (s: Login) => sessions.get(s.id) === s && Date.now() < Math.min(s.expires, s.lastUsed + idle)
  setInterval(() => {
    for (const s of sessions.values()) if (!live(s)) revoke(s.id)
  }, 10000).unref()

  async function read(req: IncomingMessage, touch: boolean) {
    const s = sessions.get(cookie(req, sid))
    if (!s) return
    if (!await s.valid()) { revoke(s.id); return }
    if (touch) s.lastUsed = Date.now()
    return s
  }

  function describe(s: Login, liveChat: boolean): SessionData {
    return { csrf: s.csrf, username, liveChat }
  }

  function requireCsrf(req: IncomingMessage, s?: Login) {
    const value = s?.csrf || cookie(req, challenge)
    if (!value || req.headers['x-csrf-token'] !== value) throw new Rejected(Reason.Forbidden)
  }

  async function login(req: IncomingMessage, res: ServerResponse, requestId: string) {
    const data = await readLogin(req)
    if (!data) throw new Rejected(Reason.InvalidField)
    // 每个工作区只有一个固定账号，所有来源共用同一限额，无法通过伪造转发头扩大额度。
    while (attempts.length && attempts[0] <= Date.now()-60_000) attempts.shift()
    if (checking || attempts.length >= 6) throw new Rejected(Reason.TooFrequent)
    attempts.push(Date.now())
    checking = true
    try {
      const match = await verifyPassword(data.password, password)
      const binding = await db.current()
      if (!match || data.username !== username || !binding) {
        await db.audit(undefined,requestId,AuditAction.Login,AuditOutcome.Denied,Reason.Unauthenticated)
        throw new Rejected()
      }
      await db.audit(binding,requestId,AuditAction.Login,AuditOutcome.Success,null)
      attempts.length = 0
      revoke(cookie(req, sid))
      const s: Login = {
        ...binding, id:nonce(), csrf:nonce(), expires: Date.now()+lifetime, lastUsed: Date.now(),
        async valid() {
          if (!live(s)) return false
          const now = await db.current()
          const ok = now?.employeeId === s.employeeId && now.version === s.version && live(s)
          if (!ok) revoke(s.id)
          return ok
        },
      }
      sessions.set(s.id,s)
      res.setHeader('Set-Cookie', sid + '=' + s.id + cookieBase)
    } finally { checking = false }
  }

  async function logout(s: Login, res: ServerResponse, requestId: string) {
    revoke(s.id)
    res.setHeader('Set-Cookie', expireCookie(sid))
    await db.audit(s,requestId,AuditAction.Logout,AuditOutcome.Success,null)
  }
  return { read, login, logout, describe, requireCsrf }
}
