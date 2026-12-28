import { fields, record } from '../../packages/contracts/memory.ts'
import { ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import type { ImageApi } from './image-api.ts'
import type { Binding } from './store.ts'
import { lookupPlan, matchFocus, outsideLookup, taskKey, type LookupFocus, type LookupPlan, type Ordinal, type ReportTarget } from './chat-lookup.ts'
import { lookupPolicy } from '../../packages/contracts/image-intent.ts'

export const maxChatSteps = 5
const list = 'list_recent_images'
const detail = 'get_image_status'

const indexes = [1, 2] as const
type Access = 'list' | readonly Ordinal[]
export interface ToolContext { messages: ToolMessage[]; access: Access; follow?: boolean }

type ToolCall = { id: string; name: typeof list } | { id: string; name: typeof detail; index: Ordinal }
interface ReadActions {
  recent(): Promise<unknown>
  status(index: Ordinal): Promise<unknown>
}

// 注册表只有两个只读能力。描述、参数约束与实际执行入口在一起，不接受模型指定的任意方法名。
const registry = {
  [list]: {
    description: '列出本人当前会话的生图记录，最多返回两条，序号 1 最新。每轮只需查一次列表。',
    parameters(access: Access) {
      if (access === 'list') return { type: 'object', properties: {}, additionalProperties: false }
    },
    parse(id: string, args: unknown, access: Access): ToolCall | undefined {
      if (access === 'list' && fields(args,[])) return {id,name:list}
    },
    read(actions: ReadActions) { return actions.recent() },
  },
  [detail]: {
    description: '按本轮列表返回的序号核实任务详情，包括进度、归档或失败原因。',
    parameters(access: Access) {
      if (access !== 'list' && access.length) return {
        type: 'object', additionalProperties: false, required: ['index'],
        properties: { index: { type: 'integer', enum: [...access], description: '本轮尚未核实的序号' } },
      }
    },
    parse(id: string, args: unknown, access: Access): ToolCall | undefined {
      if (access === 'list' || !fields(args,['index'])) return
      const index = access.find(value=>value===args.index)
      if (index !== undefined) return {id,name:detail,index}
    },
    read(actions: ReadActions, index: Ordinal) { return actions.status(index) },
  },
}

export function chatTools(access: Access) {
  return Object.entries(registry).flatMap(([name,tool])=>{
    const parameters = tool.parameters(access)
    return parameters ? [{type:'function',function:{name,description:tool.description,parameters}}] : []
  })
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
function known(name: unknown): name is keyof typeof registry {
  return typeof name === 'string' && Object.hasOwn(registry,name)
}

/** 模型协议解析及读库前分别校验。整批检查成功后才允许首次读取。 */
interface ProposedCall { id: string; name: unknown; args: unknown }
function validateBatch(access: Access, calls: ProposedCall[], previous: Set<string>) {
  if (!calls.length || calls.length > indexes.length) return
  const ids = new Set(previous)
  const targets = new Set<number>()
  const checked: ToolCall[] = []
  for (const {id,name,args} of calls) {
    if (!validId(id) || ids.has(id) || !known(name)) return
    const entry = registry[name].parse(id,args,access)
    if (!entry) return
    const target = entry.name === list ? 0 : entry.index
    if (targets.has(target)) return
    ids.add(id)
    targets.add(target)
    checked.push(entry)
  }
  return checked
}

export interface ToolRequest { content: string | null; calls: ToolCall[] }
interface AssistantMessage {
  role: 'assistant'
  content: string | null
  tool_calls: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
}
interface ToolReply { role: 'tool'; tool_call_id: string; content: string }
export type ToolMessage = AssistantMessage | ToolReply

/** 整批校验后才允许执行。只回传协议所需字段，丢弃服务商附带的其他内容。 */
export function proposedCalls(message: Record<string, unknown>, key: string) {
  const { content, tool_calls: calls } = message
  if (content != null && (typeof content !== 'string' || content.length > 2000 || content.includes(key))) return
  if (!Array.isArray(calls) || calls.length < 1 || calls.length > 2) return
  const proposed: ProposedCall[] = []
  for (const call of calls) {
    // 非流式响应也可能带有批内序号，回传时只保留调用标识、类型和函数。
    if (!record(call) || (Object.hasOwn(call, 'index') && call.index !== proposed.length)
      || call.type !== 'function'
      || !validId(call.id) || call.id.includes(key) || !fields(call.function, ['name', 'arguments'])) return
    const { name, arguments: raw } = call.function
    if (typeof raw !== 'string' || raw.length > 128) return
    let args: unknown
    try { args = JSON.parse(raw) } catch { return }
    // 两种工具都只有零个或一个整数字段，拒绝 JSON.parse 会覆盖的同名参数。
    if (raw.indexOf(':') !== raw.lastIndexOf(':')) return
    proposed.push({id:call.id,name,args})
  }
  return proposed
}

export function toolRequest(message: Record<string, unknown>, key: string, context: ToolContext): ToolRequest | undefined {
  const proposed = proposedCalls(message,key)
  if (!proposed) return
  const ids = new Set(context.messages.flatMap(item => item.role === 'tool' ? [item.tool_call_id] : []))
  const checked = validateBatch(context.access,proposed,ids)
  if (checked) return { content: null, calls: checked }
}

type Recent = ReturnType<ImageApi['recentForChat']>
type Detail = ReturnType<ImageApi['statusForChat']>
interface ImageReader<Db> {
  recentForChat(db: Db, who: Binding, session: string): Recent
  statusForChat(db: Db, who: Binding, session: string, taskId: string): Detail
}

/** 序号和缓存仅在本轮有效。详情覆盖列表中的旧状态，查不到详情也不能再沿用旧状态。 */
export function imageQueries<Db>(images: ImageReader<Db>, binding: Binding, sessionKey: string, question = '', focusKey?:string) {
  let snapshot: Awaited<Recent> | undefined
  let plan: LookupPlan | undefined
  const details = new Map<number, Awaited<Detail>>()
  const usedIds = new Set<string>()
  const policy = lookupPolicy(question)
  function access(): Access {
    if (policy !== 'allowed') return []
    if (!plan) return 'list'
    return plan.allowed.filter(index => !details.has(index))
  }
  function readers(db: Db, progress: ChatProgress[]): ReadActions {
    async function recent() {
      snapshot = await images.recentForChat(db, binding, sessionKey)
      plan = focusKey ? matchFocus(focusKey,snapshot) : lookupPlan(question,snapshot)
      progress.push({ kindCode: ChatStep.List, count: snapshot.length })
      const items = snapshot.map(({ status }, i) => ({ index: i + 1, status }))
      // 保留原始序号，不把已排除记录的状态送回模型。
      const selected = plan.target === 'previous' ? 2 : plan.target === 'latest' ? 1 : undefined
      return { items: selected ? items.filter(item=>item.index===selected) : items }
    }
    async function status(index: Ordinal) {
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
    return {recent,status}
  }
  function focus(target?:ReportTarget): LookupFocus | undefined {
    if (!snapshot?.length || plan?.notice || details.size>1) return
    const requested = plan?.target ?? target
    if (requested==='clarify' || requested==='both') return
    // 只列状态也能明确对象。读过详情却未找到时，列表旧项不能再作为追问依据。
    const index = requested==='latest' ? 1 : requested==='previous' ? 2
      : details.has(1) || snapshot.length===1 ? 1 : details.has(2) ? 2 : undefined
    if (!index || !snapshot[index-1] || (details.size && !details.get(index))) return
    const other = snapshot[index===1 ? 1 : 0]
    return {current:taskKey(snapshot[index-1].taskId),other:other && taskKey(other.taskId)}
  }
  // 明确指定的目标优先。模式、进度和原因只采用本人实际回执。
  function report(target?: ReportTarget) {
    if (policy === 'outside') return outsideLookup
    if (policy === 'disabled') return '已按要求跳过图片记录查询。'
    const rows = snapshot
    if (!rows) return '暂时无法核实当前会话的生图记录，请在“生图”面板查看原任务。'
    if (plan?.notice) return plan.notice
    if (!rows.length) return '当前会话暂无生图记录。可以回到发起生图的会话查询，或在“生图”面板查看历史任务。'
    target = plan?.target ?? target
    if (target === 'clarify' && rows.length > 1) return '要查最新一条生图记录，还是上一条？'
    const line = (index: number) => {
      const item = rows[index - 1]
      if (!item) return '当前会话没有对应的生图记录，请核对所指图片。'
      const prefix = rows.length === 1 ? '' : index === 1 ? '最新一条 · ' : '上一条 · '
      if (!details.has(index)) {
        const pending = plan?.allowed.some(n=>n===index) && /具体|原因|为什么|详情|百分比/u.test(question)
        return prefix + item.status + (pending ? '（仅查到列表，详情尚未核实）' : '')
      }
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
    const calls = validateBatch(access(),request.calls.map(({id,name,...args})=>({id,name,args})),usedIds)
    if (!calls) throw Error('本轮未开放该查询')
    const progress: ChatProgress[] = []
    const actions = readers(db,progress)
    const messages: ToolMessage[] = [{
      role: 'assistant',
      content: null,
      tool_calls: calls.map(({ id, name, ...args }) => ({
        id, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })),
    }]
    for (const call of calls) {
      signal.throwIfAborted()
      usedIds.add(call.id)
      const result = call.name === list ? await registry[list].read(actions) : await registry[detail].read(actions,call.index)
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) })
    }
    const done = snapshot?.length === 0 || plan?.notice || ((plan?.target || snapshot?.length===1) && !access().length)
    return { messages, progress, done: done ? report() : undefined }
  }
  return { run, report, access, focus }
}
