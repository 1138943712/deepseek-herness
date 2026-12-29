import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { imageReply, imageToolName } from '../../plugins/harness/image.ts'
import { gateway } from '../../plugins/harness/gateway.ts'
import { ChatStep, chatData, interruptedChat as interrupted, progressText, type ChatProgress, type ChatReply } from '../../packages/contracts/chat-progress.ts'
import { pausedChat } from '../../packages/contracts/run-control.ts'
import { httpOutcome, metrics } from './monitor.ts'

// 限制编码后的整个 JSON 请求，含历史、工具说明和图片。
const bodyLimitBytes = 8 * 1024 * 1024
const probeName = 'enterprise_probe'
const plainReply = '本地模拟对话已连接。'
type Fields = Record<string, unknown>

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function entries(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(isObject) : []
}

function text(content: unknown): string {
  if (typeof content === 'string') return content
  return entries(content)
    .filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n')
}

function isProbe(tool: Fields): boolean {
  return tool.type === 'function' && isObject(tool.function) && tool.function.name === probeName
}

function isImageTool(tool: Fields): boolean {
  return tool.type === 'function' && isObject(tool.function) && tool.function.name === imageToolName
}

function probeResult(content: unknown) {
  try {
    const result: unknown = JSON.parse(text(content))
    if (isObject(result) && result.status === 'PILOT_TOOL_OK' && result.source === 'user'
      && typeof result.imageCount === 'number' && Number.isSafeInteger(result.imageCount)
      && result.imageCount >= 0) return {count:result.imageCount,ready:result.imageReady===true && result.imageCount===0 && result.fileCount===0}
  } catch {
    // 工具错误可能是普通文本。只显示检查未通过，不回显工具原文。
    return undefined
  }
  return undefined
}

/** 仅依据本次对话历史判断是否已请求工具，两个工作区之间不共享状态。 */
function reply(messages: Fields[], tools: Fields[], localImages=true): Fields {
  if (!tools.some(isProbe)) return { content: plainReply }
  let hasRule = false
  let hasUser = false
  let canGenerate = false
  let confirmedByProbe = false
  let imageCall = false
  let receipt = ''
  let callId: string | undefined
  let count: number | undefined
  for (const message of messages) {
    if (message.role === 'user') {
      // rc.4 将动态上下文编码为 user 角色的提醒，工具返回后仍可能有新快照。
      const body = text(message.content).trim()
      if (body.startsWith('<system-reminder>') && body.endsWith('</system-reminder>')) {
        if (body.includes('The following information describes your current session')
          || body.includes('Current runtime context: none.')) {
          hasRule = body.includes('PILOT_RULE_OK')
          // 标记只决定请求哪个无参工具，真正的身份和指令仍由插件复查。
          canGenerate = hasRule && body.includes('PILOT_IMAGE_READY')
        }
        continue
      }
      hasUser = true
      confirmedByProbe = false
      imageCall = false
      receipt = ''
      callId = undefined
      count = undefined
    } else if (message.role === 'assistant') {
      const call = entries(message.tool_calls).find(tool => isProbe(tool) || isImageTool(tool))
      if (call && typeof call.id === 'string') {
        callId = call.id
        imageCall = isImageTool(call)
      }
    } else if (message.role === 'tool' && callId && message.tool_call_id === callId) {
      if (imageCall) receipt = text(message.content)
      else {
        const probe = probeResult(message.content)
        count = probe?.count
        confirmedByProbe = probe?.ready === true
      }
    }
  }
  if (!hasUser) return { content: plainReply }
  // rc.4 先构造快照、再追加本轮用户消息。插件核实原消息后，生图标记可能到探针返回时才出现。
  const imageRequested = localImages && (canGenerate || hasRule && confirmedByProbe) && tools.some(isImageTool)
  if (!callId || imageRequested && !imageCall) {
    const name = imageRequested ? imageToolName : probeName
    return { tool_calls: [{ index: 0, id: `call_${randomUUID()}`, type: 'function',
      function: { name, arguments: '{}' } }] }
  }
  if (imageCall) return { content: imageReply(receipt) }
  const rule = hasRule ? '动态上下文检查通过' : '未检测到动态上下文规则'
  const result = count === undefined ? '工具检查未通过，图片数量未知' : `工具检查通过，本轮收到 ${count} 张图片`
  return { content: `本地模拟对话完成。${rule}，${result}。` }
}

function fail(response: ServerResponse, status: number): void {
  response.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' })
  response.end(JSON.stringify({ error: { message: '工作区模型入口拒绝了该请求。' } }))
}

type Resolve = (marker: string, signal: AbortSignal, progress?: (event: ChatProgress) => void) => Promise<ChatReply>

/** 仅递交一次性标识。工作区不能指派员工、模型、服务地址或任意待外发的历史。 */
export const resolveChat: Resolve = async (marker,signal,progress) => {
  const result = await gateway('/api/v1/chat',{marker},signal,progress)
  if (result.status !== 200) throw Error(interrupted)
  const data = chatData(JSON.parse(result.body))
  if (!('reply' in data)) throw Error(interrupted)
  return data
}

async function handle(request: IncomingMessage, response: ServerResponse, firstContent: () => void,
  resolve?: Resolve): Promise<void> {
  response.setHeader('Cache-Control', 'no-store')
  if (request.method === 'GET' && request.url === '/healthz') {
    response.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok')
    return
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return fail(response, 404)
  let oversized = Number(request.headers['content-length']) > bodyLimitBytes
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) return fail(response, 400)
    size += chunk.length
    // 本地客户端可能仍在写入。读完但不保存超限内容，避免提前关连接让 413 变成 EPIPE。
    if (size > bodyLimitBytes) oversized = true
    if (!oversized) chunks.push(chunk)
  }
  if (oversized) return fail(response, 413)
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!isObject(body) || !Array.isArray(body.messages) || !body.messages.every(isObject)
    || body.stream === false) return fail(response, 400)
  const tools = entries(body.tools)
  // 接入网关后，快捷标记也要走当轮的真实原生工具决策，不能先由本地模型直接出图。
  const delta = reply(body.messages, tools, !resolve)
  const id = `chatcmpl-${randomUUID()}`
  const meta = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'local-chat' }
  // 每个增量归入同一条助手消息。只发可读文本，不触发宿主的工具执行或内部推理展示。
  function send(part: Fields) {
    if (!response.headersSent) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      part = { role:'assistant',...part }
      if (part.content || part.tool_calls) firstContent()
    }
    const chunk = { ...meta, choices: [{ index: 0, delta:part, finish_reason:null }] }
    response.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  // 仅使用最新的宿主动态上下文。规则不写入系统提示历史，旧消息中相同格式的标记不可重复兑换。
  if (typeof delta.content==='string' && delta.content.startsWith('本地模拟对话完成。')) {
    const snapshot=body.messages.findLast(message=>{
      if(message.role!=='user') return false
      const value=text(message.content).trim()
      return value.startsWith('<system-reminder>') && value.endsWith('</system-reminder>') &&
        (value.includes('The following information describes your current session') ||
         value.includes('Current runtime context: none.'))
    })
    const marker=/PILOT_MEMORY_([0-9a-f-]{36})/.exec(text(snapshot?.content))?.[1]
    if (resolve && marker) {
      const abort = new AbortController()
      response.once('close', () => { if (!response.writableFinished) abort.abort() })
      let queries = 0,task=false
      try {
        const {reply:answer,local} = await resolve(marker,abort.signal,event=>{
          abort.signal.throwIfAborted()
          if(event.kindCode===ChatStep.Task) {
            if(!task) send({content:'> 执行记录  \n'})
            task=true
          } else queries++
          send({content:'> ' + progressText(event) + '  \n'})
        })
        const fallback = local ? reply(body.messages,tools) : undefined
        if (fallback?.tool_calls) {
          delete delta.content
          delta.tool_calls = fallback.tool_calls
        } else delta.content = local ? delta.content + answer : answer
        if(task) delta.content=(answer===pausedChat?'> 本轮等待继续\n\n':'> 执行记录结束\n\n')+delta.content
        else if (queries) delta.content = '> 共调用 ' + queries + ' 次工具\n\n' + delta.content
      } catch {
        delta.content = (task ? '> 执行记录中断\n\n' : queries ? '> 已记录 ' + queries + ' 次工具调用\n\n' : '') + interrupted
      }
    } else if (resolve) delta.content = interrupted
  } else if (resolve && delta.content === plainReply) {
    delta.content = '请从已登录的工作区发送消息。'
  }
  if (response.destroyed) return
  send(delta)
  const last = { ...meta, choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }
  response.end(`data: ${JSON.stringify(last)}\n\ndata: [DONE]\n\n`)
}

/** 本机 OpenAI 兼容入口。工具由本机选择，模型返回值仅作为文字。未注入解析器的测试进程不外发。 */
export function createModelServer(monitor = metrics, resolve?: Resolve) {
  const metric = resolve ? 'model workspace local-chat ' : 'model mock local-chat '
  return createServer({ requestTimeout: 15_000, headersTimeout: 5_000 }, (request, response) => {
    const chat = request.method === 'POST' && request.url === '/v1/chat/completions'
    const first = chat ? monitor.begin(metric + 'firstContent') : undefined
    if (chat) {
      const end = monitor.begin(metric + 'streamEnd')
      const complete = () => {
        const outcome = httpOutcome(response.statusCode, 200, response.writableFinished)
        first?.(outcome === 'ok' ? 'protocol' : outcome)
        end(outcome)
      }
      response.once('finish', complete)
      response.once('close', complete)
    }
    void handle(request, response, () => first?.('ok'), resolve).catch(() => {
      if (!response.destroyed && !response.headersSent) fail(response, 400)
      else response.destroy()
    })
  })
}
