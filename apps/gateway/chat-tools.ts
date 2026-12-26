import type { PoolClient } from 'pg'
import { fields, record } from '../../packages/contracts/memory.ts'
import type { ImageApi } from './image-api.ts'
import type { Binding } from './store.ts'

export const maxChatSteps = 5
const list = 'list_recent_images'
const detail = 'get_image_status'

export const chatTools = [
  {
    type: 'function',
    function: {
      name: list,
      description: '列出本人当前会话最近两次生图的状态，序号 1 最新。每轮先查列表，空列表表示此会话暂无任务。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: detail,
      description: '按本轮列表返回的序号核实任务详情，包括进度、归档或失败原因。',
      parameters: {
        type: 'object', additionalProperties: false, required: ['index'],
        properties: { index: { type: 'integer', enum: [1, 2], description: '本轮列表中的序号' } },
      },
    },
  },
]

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
export function toolRequest(message: Record<string, unknown>, key: string, history: ToolMessage[]): ToolRequest | undefined {
  const { content, tool_calls: calls } = message
  if (content != null && (typeof content !== 'string' || content.length > 2000 || content.includes(key))) return
  if (!Array.isArray(calls) || calls.length < 1 || calls.length > 2) return
  const ids = new Set(history.flatMap(item => item.role === 'tool' ? [item.tool_call_id] : []))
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
  return { content: content ?? null, calls: checked }
}

/** 序号仅在本轮有效。列表固定后按原任务读详情，避免并发出图让同一序号指向另一张图。 */
export function imageQueries(images: ImageApi, binding: Binding, sessionKey: string) {
  let snapshot: Awaited<ReturnType<ImageApi['recentForChat']>> | undefined
  async function query(db: PoolClient, call: ToolCall) {
    if (call.name === list) {
      snapshot ??= await images.recentForChat(db, binding, sessionKey)
      return { items: snapshot.map(({ status }, i) => ({ index: i + 1, status })) }
    }
    const { index } = call
    if (!snapshot) return { error: '请先调用 list_recent_images 获取本轮序号。' }
    const task = snapshot[index - 1]
    if (task) {
      const result = await images.statusForChat(db, binding, sessionKey, task.taskId)
      if (result) {
        const { status, progress, reason } = result
        return { index, status, progress, reason }
      }
    }
    return { error: '当前会话没有可查的这条记录，请核对所指图片。' }
  }
  async function run(db: PoolClient, request: ToolRequest, signal: AbortSignal) {
    const messages: ToolMessage[] = [{
      role: 'assistant',
      content: request.content,
      tool_calls: request.calls.map(({ id, name, ...args }) => ({
        id, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })),
    }]
    for (const call of request.calls) {
      signal.throwIfAborted()
      const result = await query(db, call)
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) })
    }
    return messages
  }
  // 即使模型省略了模拟标识，也不能让模拟进度看起来像真实交付。
  function labelAnswer(answer: string) {
    if (!snapshot?.some(task => task.simulated) || answer.includes('模拟')) return answer
    const label = snapshot.every(task => task.simulated) ? '本轮查询的是模拟生图记录。'
      : snapshot[0].simulated ? '最新一条是模拟生图记录。' : '倒数第二条是模拟生图记录。'
    return label + '\n' + answer
  }
  return { run, labelAnswer }
}
