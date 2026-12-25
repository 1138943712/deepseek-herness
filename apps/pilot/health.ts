import { accessSync } from 'node:fs'
import { get } from 'node:http'
import { pilotOrigin } from '../../packages/contracts/session.ts'

const component = process.argv[2]
const slot = process.env.PILOT_SLOT
const web = component === 'web'
if (component !== 'portal' && slot !== 'a' && slot !== 'b') process.exit(1)
const authority = new URL(pilotOrigin).host
const signal = AbortSignal.timeout(3000)
if (component === 'portal') {
  accessSync('/run/entry/a/entry.sock')
  accessSync('/run/entry/b/entry.sock')
} else accessSync('/run/relay/launch.url')
if (web) {
  const model = await fetch('http://127.0.0.1:19090/healthz', { signal })
  if (!model.ok) process.exit(1)
}

// 请求实际经过中继和官方 Web 鉴权。匿名可访问也视为异常。
const address = component === 'portal'
  ? { host: '127.0.0.1', port: 8080 }
  : { socketPath: web ? '/run/relay/web.sock' : '/run/entry/entry.sock' }
// 使用 HTTP 客户端显式保留企业入口的 Host，避免被本地探针地址替换。
function check(path: string, status: number) {
  return new Promise<void>((resolve, reject) => {
    get({ ...address, path, headers: { Host: authority }, signal }, response => {
      response.resume()
      if (response.statusCode !== status) reject(new Error('健康检查未通过'))
      response.once('end', resolve)
      response.once('error', reject)
    }).on('error', reject)
  })
}
if (component === 'portal') await check('/portal', 200)
await check('/', 401)
