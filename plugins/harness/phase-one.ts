import { parseImageIntent } from '../../packages/contracts/image-intent.ts'

/** Harness Web 0.3.0-rc.4 本地探针。只统计本轮输入，不读文件、不保存正文、不发请求。 */
export const name = 'enterprise-phase-one'
export const inject = ['agents', 'sessions', 'systemPrompt', 'tools']

// 本地模块只声明用到的 Cordis 接口，避免在宿主旁再装一份 Harness。
interface Session {
  readonly header: { readonly origin?: string }
}

interface Agent {
  readonly id: string
  readonly session: Session
  readonly status: string
}

interface SessionEvent {
  readonly type: string
  readonly seq: number
  readonly surfaceOp?: string
  readonly data: unknown
}

interface ProbeTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: { type: 'string' }
    render(args: unknown, value: unknown): { type: 'text', text: string }[]
  }
  execute(args: unknown, exec: { agent?: Agent, signal: AbortSignal }): Promise<string>
  presentCall(): { card: 'generic', title: string }
  presentResult(): { card: 'generic', title: string }
}

export interface ProbeContext {
  on(event: 'session/event', listener: (session: Session, event: SessionEvent) => void): void
  agents: {
    get(id: string): Agent | undefined
    currentInitiator(): Agent | undefined
  }
  systemPrompt: {
    context(entry: {
      name: string
      order: number
      interpolate: false
      text(context: { session?: Session }): string
    }): void
  }
  tools: { register(tool: ProbeTool): void }
}

interface InputSummary {
  imageReady?: true
  messageSeq: number
  textLength: number
  imageCount: number
  fileCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** 仅接受 Web 宿主已验证的附件引用。文件名、内容、路径和附件编号不进入结果。 */
function summarize(content: readonly unknown[], messageSeq: number): InputSummary | undefined {
  let text = ''
  let imageCount = 0
  let fileCount = 0
  for (const block of content) {
    if (!isRecord(block)) return
    if (block.type === 'text' && typeof block.text === 'string') {
      text += block.text
      continue
    }
    const ref = block.attachment
    if (!isRecord(ref) || !isIdentifier(ref.attachmentId)) return
    if (block.type === 'image' && isPositiveInteger(ref.width) && isPositiveInteger(ref.height)
      && isPositiveInteger(ref.bytes) && typeof ref.mediaType === 'string'
      && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(ref.mediaType)) {
      imageCount++
    } else if (block.type === 'file' && isIdentifier(ref.name)
      && (ref.bytes === 0 || isPositiveInteger(ref.bytes))) {
      fileCount++
    } else {
      return
    }
  }

  // Web 把引用序列化为 Markdown。探针只接受单行普通文本，混合引用或代码时不猜测来源。
  if (!text.trim() || /[\r\n<>＞`~"'“”‘’「」『』]|^(?: {4}|\t)/u.test(text)) return
  const summary: InputSummary = { messageSeq, textLength: Array.from(text).length, imageCount, fileCount }
  if (content.length === 1 && !fileCount && !imageCount && parseImageIntent(text)) summary.imageReady = true
  return summary
}

/** 同一个工具可重复读取。只有当前 Web 所有者在本轮提交的输入可参与统计。 */
export function apply(ctx: ProbeContext): void {
  // Session 对象才是活动会话边界，跨实例同号、恢复或下一轮均不能沿用上一次统计。
  const turns = new WeakMap<Session, InputSummary | undefined>()
  ctx.on('session/event', (session, event) => {
    if (session.header.origin === 'subagent') return
    if (event.type === 'turn/start') turns.set(session, undefined)
    if (event.type === 'turn/end') turns.delete(session)
    if (!turns.has(session) || event.type !== 'user/message' || event.surfaceOp !== 'append') return
    const message = event.data
    if (!isRecord(message) || !isRecord(message.source) || message.source.kind !== 'user') return
    // 0.3.0-rc.4 的 Web 普通输入带 rpcId，非所有者额外带 principal。后续无效输入必须清空旧结果。
    const owner = message.role === 'user' && isIdentifier(message.id)
      && isIdentifier(message.source.rpcId) && !Object.hasOwn(message.source, 'principal')
    turns.set(session, owner && Array.isArray(message.content)
      ? summarize(message.content, event.seq) : undefined)
  })

  ctx.systemPrompt.context({
    name: 'enterprise-pilot',
    order: 800,
    interpolate: false,
    text: ({ session }) => session && turns.has(session) ? 'PILOT_RULE_OK' : '',
  })

  ctx.tools.register({
    name: 'enterprise_probe',
    description: '检查本轮 Web 输入及附件数量。仅本地测试，不生成图片。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_, value) => {
        if (typeof value !== 'string') throw new Error('探针结果格式错误')
        return [{ type: 'text', text: value }]
      },
    },
    async execute(args, { agent, signal }) {
      signal.throwIfAborted()
      if (!isRecord(args) || Object.keys(args).length !== 0) throw new Error('探针不接受参数')
      if (!agent || agent.status !== 'running' || ctx.agents.get(agent.id) !== agent
        || ctx.agents.currentInitiator() !== agent) throw new Error('缺少当前会话')
      const summary = turns.get(agent.session)
      if (!summary) throw new Error('本轮没有可核验的本人 Web 输入')
      return JSON.stringify({ status: 'PILOT_TOOL_OK', source: 'user', ...summary })
    },
    presentCall: () => ({ card: 'generic', title: '检查本轮消息和附件' }),
    presentResult: () => ({ card: 'generic', title: '本轮消息和附件检查结果' }),
  })
}
