import { readFileSync } from 'node:fs'
import { request } from 'node:http'

export interface Reply { status: number; body: string; requestId?: string }

/** 仅访问本工作区独享的网关套接字。每次最多发一个请求，不重定向、不自动重试。 */
export function gateway(path: string, body?: object, signal?: AbortSignal): Promise<Reply> {
  const secret = readFileSync('/run/secrets/memory_token', 'utf8').trim()
  const json = body ? JSON.stringify(body) : ''
  const chat = path === '/api/v1/chat'
  const timeout = AbortSignal.timeout(chat ? 60000 : path === '/turn' ? 8000 : 3000)
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath: '/run/memory/gateway.sock', path, method: body ? 'POST' : 'GET', agent: false,
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: {
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) } : {}),
        Authorization: 'Bearer ' + secret,
      },
    }, res => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        if ((size += chunk.length) > (chat ? 70000 : 20000)) res.destroy(new Error('响应超限'))
        else chunks.push(chunk)
      })
      res.once('error', reject)
      res.once('end', () => {
        const id = res.headers['x-request-id']
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'),
          requestId: typeof id === 'string' ? id : undefined })
      })
    })
    req.once('error', reject)
    req.end(json)
  })
}
