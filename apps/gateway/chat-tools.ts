import { fields } from '../../packages/contracts/memory.ts'
import { ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import type { ImageApi } from './image-api.ts'
import type { Binding } from './store.ts'
import { lookupPlan, matchFocus, outsideLookup, taskKey, type LookupFocus, type LookupPlan, type Ordinal, type ReportTarget } from './chat-lookup.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import { lookupPolicy } from '../../packages/contracts/image-intent.ts'

import { checkedCalls, defineQuery, definitions, proposedCalls, readBatch, validateBatch, type Definition, type ToolMessage } from './read-tools.ts'
import { preferenceRegistry, type PreferenceAccess, type PreferenceCall } from './preference-tools.ts'

export { proposedCalls, type ToolMessage }
export const maxChatSteps = 5
const list = 'list_recent_images'
const detail = 'get_image_status'

type Access = 'list' | readonly Ordinal[]
export interface ToolContext { messages: ToolMessage[]; access: Access; follow?: boolean; memory?:PreferenceAccess }
type ImageQuery = { id:string;name:typeof list } | { id:string;name:typeof detail;index:Ordinal }
export type ToolCall = ImageQuery | PreferenceCall
export interface ToolRequest { content: string | null; calls: ToolCall[] }

function imageRegistry(access:Access):Definition<ImageQuery>[] {
  if (access==='list') return [{
    name:list,
    description:'列出本人当前会话的生图记录，最多返回两条，序号 1 最新。每轮只需查一次列表。',
    parameters:{type:'object',properties:{},additionalProperties:false},
    parse:(id,args)=>fields(args,[])?{id,name:list}:undefined,
    target:()=>0,
  }]
  if (!access.length) return []
  return [defineQuery<ImageQuery,Ordinal>(detail,'按本轮列表返回的序号核实任务详情，包括进度、归档或失败原因。',
    'index',access,(id,index)=>({id,name:detail,index}),call=>call.name===detail?call.index:0)]
}

export function chatTools(access: Access,memory?:PreferenceAccess) {
  return memory ? definitions(preferenceRegistry(memory)) : definitions(imageRegistry(access))
}

export function toolRequest(message: Record<string, unknown>, key: string, context: ToolContext): ToolRequest | undefined {
  const proposed = proposedCalls(message,key)
  if (!proposed) return
  const ids = new Set(context.messages.flatMap(item => item.role === 'tool' ? [item.tool_call_id] : []))
  const checked = context.memory ? validateBatch(preferenceRegistry(context.memory),proposed,ids)
    : validateBatch(imageRegistry(context.access),proposed,ids)
  if (checked) return { content: null, calls: checked }
}

type Recent = ReturnType<ImageApi['recentForChat']>
type Detail = ReturnType<ImageApi['statusForChat']>
export interface ImageReader<Db> {
  recentForChat(db: Db, who: Binding, session: string): Recent
  statusForChat(db: Db, who: Binding, session: string, taskId: string): Detail
}

/** 序号和缓存仅在本轮有效。详情覆盖列表中的旧状态，查不到详情也不能再沿用旧状态。 */
export function imageQueries<Db>(images: ImageReader<Db>, binding: Binding, sessionKey: string, question = '', focusKey?:string) {
  let snapshot: Awaited<Recent> | undefined
  let plan: LookupPlan | undefined
  const details = new Map<number, Awaited<Detail>>()
  const usedIds = new Set<string>()
  const policy = memoryDirectives(question).discardHistory ? 'disabled' : lookupPolicy(question)
  function access(): Access {
    if (policy !== 'allowed') return []
    if (!plan) return 'list'
    return plan.allowed.filter(index => !details.has(index))
  }
  function readers(db: Db, progress: ChatProgress[]) {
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
  async function run(db: Db, request: {content:string|null;calls:unknown}, signal: AbortSignal) {
    const calls = checkedCalls(imageRegistry(access()),request.calls,usedIds)
    if (!calls) throw Error('本轮未开放该查询')
    const progress: ChatProgress[] = []
    const actions = readers(db,progress)
    const messages=await readBatch(calls,usedIds,signal,call=>
      call.name===list ? actions.recent() : actions.status(call.index))
    const done = snapshot?.length === 0 || plan?.notice || ((plan?.target || snapshot?.length===1) && !access().length)
    return { messages, progress, calls, done: done ? report() : undefined }
  }
  return { run, report, access, focus, taskKeys:()=>snapshot?.map(row=>taskKey(row.taskId)) ?? [] }
}
