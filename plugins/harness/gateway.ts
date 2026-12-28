import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { chatData, ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'

export interface Reply { status: number; body: string; requestId?: string }
type Progress = (event: ChatProgress) => void

/** 私有 SSE 只接受单行 data 帧。最后一帧是完整答复，等流正常关闭后才采信。 */
export async function readChatStream(chunks: AsyncIterable<Uint8Array>, progress: Progress): Promise<string> {
  const decoder = new TextDecoder('utf-8',{fatal:true})
  let pending = '', bytes = 0, events=0
  let result: string | undefined
  let list: Extract<ChatProgress,{count:number}> | undefined
  const seen = new Set<number>()
  for await (const chunk of chunks) {
    if ((bytes += chunk.length) > 72000) throw Error('对话流超限')
    pending += decoder.decode(chunk,{stream:true})
    let end
    while ((end = pending.indexOf('\n\n')) >= 0) {
      if (result || !pending.startsWith('data: ')) throw Error('对话帧异常')
      const raw = pending.slice(6,end)
      pending = pending.slice(end+2)
      const data = chatData(JSON.parse(raw))
      if ('reply' in data) {
        if (events && data.local) throw Error('查询模式异常')
        result = raw
        continue
      }
      if(++events>64) throw Error('进度超限')
      if(data.kindCode===ChatStep.Task) { progress(data);continue }
      if ('count' in data) {
        if (list) throw Error('重复列表')
        list = data
      } else {
        if (!list || (list.kindCode === ChatStep.List) !== (data.kindCode === ChatStep.Detail)
          || data.index > list.count || seen.has(data.index)) throw Error('详情序号异常')
        seen.add(data.index)
      }
      progress(data)
    }
  }
  if (!result || pending || decoder.decode()) throw Error('对话流不完整')
  return result
}

/** 仅访问本工作区独享的网关套接字。每次最多发一个请求，不重定向、不自动重试。 */
export function gateway(path: string, body?: object, signal?: AbortSignal, progress?: Progress): Promise<Reply> {
  const secret = readFileSync('/run/secrets/memory_token', 'utf8').trim()
  const json = body ? JSON.stringify(body) : ''
  const chat = path === '/api/v1/chat'
  const timeout = AbortSignal.timeout(chat ? 195000 : path === '/turn' ? 8000 : 3000)
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath: '/run/memory/gateway.sock', path, method: body ? 'POST' : 'GET', agent: false,
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: {
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) } : {}),
        ...(chat && progress ? {Accept:'text/event-stream'} : {}),
        Authorization: 'Bearer ' + secret,
      },
    }, res => {
      const id = res.headers['x-request-id']
      const meta = {status:res.statusCode ?? 0, requestId:typeof id === 'string' ? id : undefined}
      // 旧入口忽略 Accept，仍可一次返回 JSON。断流时不能用相同票据再请求一次。
      if (chat && progress && meta.status === 200 && res.headers['content-type']?.split(';')[0] === 'text/event-stream') {
        void readChatStream(res,progress).then(body=>resolve({...meta,body}),reject)
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        if ((size += chunk.length) > (chat || path === '/api/v1/agent/recover' ? 70000 : 20000)) res.destroy(new Error('响应超限'))
        else chunks.push(chunk)
      })
      res.once('error', reject)
      res.once('end', () => resolve({...meta,body:Buffer.concat(chunks).toString('utf8')}))
    })
    req.once('error', reject)
    req.end(json)
  })
}
