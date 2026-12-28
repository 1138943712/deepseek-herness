import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { rmSync, writeFileSync } from 'node:fs'
import { pilotOrigin as origin } from '../../packages/contracts/session.ts'
import { createModelServer, resolveChat } from './model.ts'
import { reconnectChat } from './chat-reconnect.ts'
import { localWebRelay } from './bridge.ts'
import { startReports } from './monitor.ts'

const slot = process.env.PILOT_SLOT
if (slot !== 'a' && slot !== 'b') throw Error('工作区标识有误')
const authority = new URL(origin).host
const socket = '/run/relay/web.sock'
const linkFile = '/run/relay/launch.url'
process.umask(0o077)
rmSync(linkFile, { force: true })
rmSync(socket, { force: true })

// 每个工作区的模型服务仅位于本容器的回环网络，禁止透传宿主机的凭据。
const model = createModelServer(undefined, reconnectChat(resolveChat))
startReports('workspace')
model.listen(19090, '127.0.0.1', () => {
  const web = spawn(process.execPath, [
    '/opt/dsh/apps/cli/lib/bin.js', 'web',
    '--patch', '/opt/pilot/deploy/pilot/cordis.patch.yml', '--no-open',
    '--host', '127.0.0.1', '--port', '3080', '--trusted-host', authority,
    '--public-url', origin + '/',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  const stop = () => web.kill('SIGTERM')
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  // 不把带启动令牌的 URL、模型内容或会话输出写入 Docker 日志。
  const relay = localWebRelay()
  let ready = false
  createInterface({ input: web.stdout }).on('line', line => {
    const value = line.match(/dsh web: (http:\/\/[^\s]+)/u)?.[1]
    if (!value || ready) return
    const url = new URL(value)
    if (url.origin !== origin || !url.searchParams.has('token')) return
    ready = true
    relay.listen(socket, () => {
      writeFileSync(linkFile, url.href, { mode: 0o600 })
      console.log('工作区 ' + slot.toUpperCase() + ' 就绪 · 对话通过本实例网关')
    })
  })
  createInterface({ input: web.stderr }).on('line', line => {
    // 仅在启动失败时输出可定位的错误类别，详细诊断保留在容器内存盘。
    if (!ready && !/token|Bearer|Cookie|key=|secret/i.test(line)) {
      writeFileSync('/tmp/startup.log', line.slice(0, 500) + '\n', {flag: 'a', mode: 0o600})
    }
  })
  web.once('exit', code => {
    console.error('Harness Web 进程结束，退出码', code)
    process.exit(code ?? 1)
  })
})
