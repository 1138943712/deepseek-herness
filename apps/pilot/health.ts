import { accessSync } from 'node:fs'
import { get } from 'node:http'

const slot = process.env.PILOT_SLOT
const web = process.argv[2] === 'web'
if (slot !== 'a' && slot !== 'b') process.exit(1)
const authority = slot === 'a' ? '127.0.0.1:18681' : 'localhost:18682'
const signal = AbortSignal.timeout(3000)
accessSync('/run/relay/launch.url')
if (web) {
  const model = await fetch('http://127.0.0.1:19090/healthz', { signal })
  if (!model.ok) process.exit(1)
}

// 请求实际经过中继和官方 Web 鉴权。匿名可访问也视为异常。
const address = web ? { socketPath: '/run/relay/web.sock' } : { host: '127.0.0.1', port: 8080 }
get({ ...address, headers: { Host: authority }, signal }, response => {
  response.resume()
  if (response.statusCode !== 401) process.exitCode = 1
}).on('error', () => process.exit(1))
