import { fields, record } from '../../packages/contracts/memory.ts'
import { ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import type { ImageApi } from './image-api.ts'
import type { Binding } from './store.ts'

export const maxChatSteps = 5
const list = 'list_recent_images'
const detail = 'get_image_status'

const indexes = [1, 2] as const
type Ordinal = typeof indexes[number]
type Access = 'list' | readonly Ordinal[]
export interface ToolContext { messages: ToolMessage[]; access: Access }

/** 仅从网关本轮的查询快照派生；对外的参数范围和实际读库使用同一份约束。 */
export function chatTools(access: Access) {
  if (access === 'list') return [{
    type: 'function',
    function: {
      name: list,
      description: '列出本人当前会话的生图记录，最多返回两条，序号 1 最新。每轮只需查一次列表。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  }]
  if (!access.length) return []
  return [{
    type: 'function',
    function: {
      name: detail,
      description: '按本轮列表返回的序号核实任务详情，包括进度、归档或失败原因。',
      parameters: {
        type: 'object', additionalProperties: false, required: ['index'],
        properties: { index: { type: 'integer', enum: access, description: '本轮尚未核实的序号' } },
      },
    },
  }]
}

function permitted(access: Access, calls: ToolCall[]) {
  if (access === 'list') return calls.length === 1 && calls[0].name === list
  const remaining = new Set(access)
  return calls.length > 0 && calls.every(call => call.name === detail && remaining.delete(call.index))
}

type ToolCall = { id: string; name: typeof list } | { id: string; name: typeof detail; index: 1 | 2 }
export interface ToolRequest { content: string | null; calls: ToolCall[] }
interface AssistantMessage {
  role: 'assistant'
  content: string | null
  tool_calls: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
}
interface ToolReply { role: 'tool'; tool_call_id: string; content: string }
export type ToolMessage = AssistantMessage | ToolReply

/** 整批校验后才允许执行。只回传协议所需字段，丢弃服务商附带的其他内容。 */
export function toolRequest(message: Record<string, unknown>, key: string, context: ToolContext): ToolRequest | undefined {
  const { content, tool_calls: calls } = message
  if (content != null && (typeof content !== 'string' || content.length > 2000 || content.includes(key))) return
  if (!Array.isArray(calls) || calls.length < 1 || calls.length > 2) return
  const ids = new Set(context.messages.flatMap(item => item.role === 'tool' ? [item.tool_call_id] : []))
  const checked: ToolCall[] = []
  for (const call of calls) {
    // 非流式响应也可能带有批内序号，回传时只保留调用标识、类型和函数。
    if (!record(call) || (Object.hasOwn(call, 'index') && call.index !== checked.length)
      || call.type !== 'function'
      || typeof call.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(call.id)
      || ids.has(call.id) || call.id.includes(key) || !fields(call.function, ['name', 'arguments'])) return
    const { name, arguments: raw } = call.function
    if (typeof raw !== 'string' || raw.length > 128 || (name !== list && name !== detail)) return
    let args: unknown
    try { args = JSON.parse(raw) } catch { return }
    if (name === list) {
      if (!fields(args, [])) return
      checked.push({ id: call.id, name })
    } else {
      if (!fields(args, ['index']) || (args.index !== 1 && args.index !== 2)) return
      checked.push({ id: call.id, name, index: args.index })
    }
    ids.add(call.id)
  }
  if (permitted(context.access,checked)) return { content: content ?? null, calls: checked }
}

export type ReportTarget = 'latest' | 'previous' | 'both' | 'clarify'
type Recent = ReturnType<ImageApi['recentForChat']>
type Detail = ReturnType<ImageApi['statusForChat']>
interface ImageReader<Db> {
  recentForChat(db: Db, who: Binding, session: string): Recent
  statusForChat(db: Db, who: Binding, session: string, taskId: string): Detail
}

/** 序号和缓存仅在本轮有效。详情覆盖列表中的旧状态，查不到详情也不能再沿用旧状态。 */
export function imageQueries<Db>(images: ImageReader<Db>, binding: Binding, sessionKey: string) {
  let snapshot: Awaited<Recent> | undefined
  const details = new Map<number, Awaited<Detail>>()
  function access(): Access {
    if (!snapshot) return 'list'
    const size = snapshot.length
    return indexes.filter(index => index <= size && !details.has(index))
  }
  async function query(db: Db, call: ToolCall, progress: ChatProgress[]) {
    if (call.name === list) {
      snapshot = await images.recentForChat(db, binding, sessionKey)
      progress.push({ kindCode: ChatStep.List, count: snapshot.length })
      return { items: snapshot.map(({ status }, i) => ({ index: i + 1, status })) }
    }
    const { index } = call
    const task = snapshot?.[index - 1]
    if (!task) throw Error('本轮没有该图片记录')
    const result = await images.statusForChat(db, binding, sessionKey, task.taskId)
    details.set(index,result)
    progress.push({ kindCode: ChatStep.Detail, index, found: result !== undefined })
    if (result) {
      const { status, progress, reason } = result
      return { index, status, progress, reason }
    }
    return { index, error: '当前会话没有可查的这条记录，请核对所指图片。' }
  }
  // 模型决定继续查什么、向用户展示哪一条。模式、进度和原因只采用本人实际回执。
  function report(target?: ReportTarget) {
    const rows = snapshot
    if (!rows) return '暂时无法核实当前会话的生图记录，请在“生图”面板查看原任务。'
    if (!rows.length) return '当前会话暂无生图记录。可以回到发起生图的会话查询，或在“生图”面板查看历史任务。'
    if (target === 'clarify' && rows.length > 1) return '要查最新一条生图记录，还是上一条？'
    const line = (index: number) => {
      const item = rows[index - 1]
      if (!item) return '当前会话没有对应的生图记录，请核对所指图片。'
      const prefix = rows.length === 1 ? '' : index === 1 ? '最新一条 · ' : '上一条 · '
      if (!details.has(index)) return prefix + item.status
      const result = details.get(index)
      if (!result) return prefix + '暂时无法核实详情，请在“生图”面板查看原任务。'
      const progress = result.progress === undefined ? '' : '（' + result.progress + '%）'
      return prefix + result.status + progress + (result.reason ? '。' + result.reason + '。' : '')
    }
    if (target === 'latest') return line(1)
    if (target === 'previous') return line(2)
    if (!target && details.size === 1) return line(details.has(1) ? 1 : 2)
    return rows.map((_, i) => line(i + 1)).join('\n')
  }
  async function run(db: Db, request: ToolRequest, signal: AbortSignal) {
    if (!permitted(access(),request.calls)) throw Error('本轮未开放该查询')
    const progress: ChatProgress[] = []
    const messages: ToolMessage[] = [{
      role: 'assistant',
      content: request.content,
      tool_calls: request.calls.map(({ id, name, ...args }) => ({
        id, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })),
    }]
    for (const call of request.calls) {
      signal.throwIfAborted()
      const result = await query(db, call, progress)
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) })
    }
    return { messages, progress, done: snapshot?.length === 0 ? report() : undefined }
  }
  return { run, report, access }
}
