import { execFileSync } from 'node:child_process'

export const slots = ['a', 'b'] as const
export type Slot = typeof slots[number]
export const origins = { a: 'http://127.0.0.1:18681', b: 'http://localhost:18682' } as const

/** 固定目标和字符集，拒绝将意外的容器输出传给浏览器。 */
export function verifyLink(slot: Slot, link: string): string {
  const prefix = origins[slot] + '/?token='
  if (!link.startsWith(prefix) || !/^[a-zA-Z0-9_-]{43}$/.test(link.slice(prefix.length))) {
    throw new Error('工作区地址格式不符')
  }
  return link
}

export function readLink(slot: Slot) {
  const value = execFileSync('docker', ['compose', 'exec', '-T', 'web-' + slot, 'cat', '/tmp/launch.url'],
    { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 15_000 })
  return verifyLink(slot, value)
}

// 使用系统的顶层导航，保留 Harness 的跨站拦截。启动链接不写入网页或命令输出。
if (import.meta.main) {
  try {
    const slot = process.argv[2]
    if (slot !== undefined && slot !== 'a' && slot !== 'b') throw Error('工作区不存在')
    const links = slot ? [readLink(slot)] : slots.map(readLink)
    execFileSync('/usr/bin/open', links, { stdio: 'ignore', timeout: 15_000 })
    console.log('已请求浏览器打开本机模拟工作区')
  } catch {
    console.error('无法打开入口，请检查 docker compose ps 和工作区参数 a 或 b。')
    process.exitCode = 1
  }
}
