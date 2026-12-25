import { scopeBrowserCache } from '../../packages/contracts/browser-cache.ts'
import { accounts } from '../../packages/contracts/session.ts'

export const name = 'enterprise-browser-cache'
export const inject = ['webServer']

interface BrowserContext {
  on(event: 'webserver/index-inject', listener: (table: {kind: 'script'; placement: 'head'; text: string}[]) => void): void
}

/** 在官方前端启动前注入固定工作区的缓存范围。员工身份仍由后台绑定和登录会话核验。 */
export function apply(ctx: BrowserContext) {
  const slot = process.env.PILOT_SLOT
  if (slot !== 'a' && slot !== 'b') throw Error('工作区标识有误')
  const text = '(' + scopeBrowserCache.toString() + ')(() => ' + JSON.stringify(accounts[slot]) + ')'
  ctx.on('webserver/index-inject', table => table.unshift({ kind: 'script', placement: 'head', text }))
}
