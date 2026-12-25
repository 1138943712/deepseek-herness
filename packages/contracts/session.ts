/** 本机唯一登录来源。官方 Web、插件回执、入口和测试共用。 */
export const pilotOrigin = 'http://127.0.0.1:18681'
export const portalUrl = pilotOrigin + '/portal'
export const accounts = { a: 'pilot-a', b: 'pilot-b' } as const
export type Slot = keyof typeof accounts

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
}
