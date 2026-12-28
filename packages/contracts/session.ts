/** 官方 Web 与内部套接字保持固定来源。局域网地址仅由对外入口使用。 */
export const pilotOrigin = 'http://127.0.0.1:18681'
export const portalUrl = pilotOrigin + '/portal'
export const accounts = { a: 'pilot-a', b: 'pilot-b' } as const
export type Slot = keyof typeof accounts

/** 只接受明确配置的私有 IPv4 地址。拒绝通配地址、主机名、端口及 URL。 */
export function lanOrigin(address?: string) {
  if (!address) return
  const ip = address.split('.')
  if (ip.length !== 4 || ip.some(part => !/^(?:0|[1-9]\d{0,2})$/u.test(part) || Number(part) > 255)) {
    throw Error('内网地址格式无效')
  }
  const [first, second] = ip.map(Number)
  if (first !== 10 && !(first === 172 && second >= 16 && second <= 31) && !(first === 192 && second === 168)) {
    throw Error('内网入口只接受私有 IPv4 地址')
  }
  return 'http://' + address + ':18681'
}

/** 入口仅接收账号和密码。客户端不能声明员工编号或目标实例。 */
export function loginFields(input: unknown): {username: string, password: string} | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 2) return null
  const item = input as Record<string, unknown>
  if (typeof item.username !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.username)
    || typeof item.password !== 'string' || !item.password || item.password.length > 256) return null
  return { username: item.username, password: item.password }
}

export const authPaths = {
  session: '/api/v1/session', login: '/api/v1/login', logout: '/api/v1/logout',
} as const

export interface SessionData {
  csrf: string
  username: string | null
  liveChat?: boolean
  canManageAgent?: boolean
}
