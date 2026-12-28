import type { PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import type { ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { followReference, lookupPolicy, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { outsideLookup, type LookupFocus, type ReportTarget } from './chat-lookup.ts'
import { MemoryStatus } from '../../packages/contracts/memory-codes.ts'
import { agentTools } from './agent-tools.ts'
import type { Scope } from '../../packages/contracts/memory-rules.ts'
import type { Memory, Reference } from '../../packages/contracts/memory.ts'
import { digest, memoryStore, type EventKey } from './memory-store.ts'
import { blockedChat, chatModel, chatTemplateVersion, completeChat, type Completion, type Pair, type Usage } from './deepseek-chat.ts'
import { measureModel } from './monitor-model.ts'
import { maxChatSteps, type ToolMessage } from './chat-tools.ts'
import type { Binding, Store } from './store.ts'
import { imageAgent } from './image-agent.ts'
import { analyzeImage, visionTemplateVersion, type Observation } from './deepseek-vision.ts'
import type { ImageApi } from './image-api.ts'
import type { MessageKey } from '../../packages/contracts/image.ts'

export interface Turn extends EventKey {
  text: string; binding: Binding; refs: Reference[]; omitHistory: boolean; source?: MessageKey; selected?: string; additional?:string[]; aspectRatio?:import('../../packages/contracts/image-options.ts').AspectRatio
  scope?: Scope
  previousEventKey?: string
}
interface Conversation { revision: string; expires: number; pairs: Pair[]; eventKey:string; focus?:LookupFocus }
const maxSessions = 64
const ttl = 30 * 60_000

/** 每个入口独立。只保留成功的本人问答，最多六轮，授权或生效版本集合变化即弃用旧上下文。 */
export function recentChat(now = Date.now) {
  const chats = new Map<string, Conversation>()
  const index = (turn: Turn) => digest(turn.binding.employeeId,String(turn.binding.version),turn.sessionKey)
  function sweep() {
    for (const [id, chat] of chats) if (chat.expires <= now()) chats.delete(id)
  }
  function get(turn: Turn, revision: string) {
    if (turn.omitHistory) return []
    const id = index(turn)
    const chat = chats.get(id)
    if (!chat || chat.expires <= now() || chat.revision !== revision) {
      chats.delete(id)
      return []
    }
    return chat.pairs
  }
  function previous(turn:Turn,revision:string) {
    if (!turn.previousEventKey || !get(turn,revision).length) return
    const chat = chats.get(index(turn))
    if (chat?.eventKey===turn.previousEventKey) return chat.focus
  }
  function add(turn: Turn, revision: string, answer: string, focus?:LookupFocus) {
    if (turn.omitHistory) return
    const pairs = [...get(turn,revision), {question:turn.text, answer}].slice(-6)
    let size = 0
    for (let n = pairs.length - 1; n >= 0; --n) {
      size += pairs[n].question.length + pairs[n].answer.length
      if (size > 24000) { pairs.splice(0,n+1); break }
    }
    const id = index(turn)
    chats.delete(id)
    const oldest = chats.keys().next().value
    if (oldest && chats.size >= maxSessions) chats.delete(oldest)
    chats.set(id,{revision,pairs,expires:now()+ttl,eventKey:turn.eventKey,focus})
  }
  return { get, add, previous, sweep }
}

export const unavailable = 'DeepSeek 对话未完成，请核对本轮状态。系统不会自动重发。'

export function localNotice(text: string, pureText: boolean, key: string): string | undefined {
  if (!pureText) return '普通对话只接收文字，本轮未向 DeepSeek 发送附件或消息。'
  if (!text.trim()) return '请输入 1 至 2000 字的纯文本，本轮未调用 DeepSeek。'
  if (blockedChat(text,key)) return '消息可能包含凭据或隐私数据，请移除后再发送。本轮没有外发对话。'
  if (lookupPolicy(text)==='outside') return outsideLookup
}

async function activeRevision(db: PoolClient, employee: string) {
  const version = await db.query<{revision:string}>(`SELECT coalesce(string_agg(
    memory_id::text || ':' || version_no::text, ',' ORDER BY memory_id),'') AS revision
    FROM app.memory_version WHERE employee_id=$1 AND status_code=$2`,[employee,MemoryStatus.Active])
  return digest(version.rows[0].revision)
}

export async function registerUsage(db:PoolClient,employee:string,event:string,version:number,step=1) {
  const result=await db.query(`INSERT INTO app.chat_usage
    (employee_id,event_key,model_id,template_version,status_code,step_no) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT DO NOTHING`,[employee,event,chatModel,version,ChatStatus.Registered,step])
  return result.rowCount===1
}

export async function settleUsage(db:PoolClient,employee:string,event:string,usage:Usage,success:boolean,step=1) {
  const updated=await db.query(`UPDATE app.chat_usage SET status_code=$3,input_tokens=$4,output_tokens=$5
    WHERE employee_id=$1 AND event_key=$2 AND status_code=$6 AND step_no=$7`,[employee,event,
    success ? ChatStatus.Completed : ChatStatus.Unconfirmed,usage.inputTokens,usage.outputTokens,ChatStatus.Registered,step])
  if(updated.rowCount!==1) throw Error('模型用量未确认')
}

const changed = '本轮对话期间记忆已变更，已隐藏旧回答。请重新提问。'
const accepted = (result: Completion) => !!(result.answer || result.image || result.tools || result.report)

export function chatService(store: Store, key: string, images: ImageApi, request: typeof fetch = fetch, root='/opt/private-assets') {
  const history = recentChat()
  async function respond(turn: Turn, client: AbortSignal, progress?: (event: ChatProgress) => void): Promise<string> {
    const signal = AbortSignal.any([client, AbortSignal.timeout(50_000)])
    const { binding, eventKey, text } = turn
    const employee = binding.employeeId
    const notice = localNotice(text,true,key)
    if (notice) return notice
    const textOnly = lookupPolicy(text)==='disabled'
    signal.throwIfAborted()
    const permit = await store.transaction(binding, async db => {
      const memory = memoryStore(db,employee,randomUUID())
      await memory.lock()
      const known: Memory[] = []
      for (const ref of turn.refs) {
        const match = (await memory.current(ref.memoryId)).find(x => x.versionNo === ref.versionNo)
        if (match?.statusCode === MemoryStatus.Active) known.push(match)
      }
      // 只比较版本，不持久化规则正文或会话历史。删除、停用或替换后不沿用旧答复。
      const revision = await activeRevision(db,employee)
      const reference = followReference(text)
      const focusKey = reference && history.previous(turn,revision)?.[reference]
      if (reference==='other' && !focusKey) return {clarify:'无法确定另一张图片。请说明要查当前会话的最新一条，还是上一条。'}
      const candidates = textOnly ? [] : await images.candidates(db,binding,turn.sessionKey,
        requiresImageEvidence(text,true) ? '' : text)
      signal.throwIfAborted()
      if (reference==='current' && !focusKey && candidates.length && /它|那张|这张/u.test(text)) {
        return {clarify:'无法确定你指的图片。请说明要查当前会话的最新一条，还是上一条。'}
      }
      if (!await registerUsage(db,employee,eventKey,chatTemplateVersion)) return
      signal.throwIfAborted()
      return { known, revision, candidates, focusKey }
    })
    if (!permit) return '本条消息已处理，不会重复提交。'
    if (permit.clarify!==undefined) return permit.clarify
    const {known,revision,candidates,focusKey} = permit
    const rules=known.map(row=>row.ruleText)
    const pairs = textOnly || focusKey ? [] : history.get(turn,revision)
    const trace: ToolMessage[] = []
    const query = agentTools(images,binding,turn,focusKey,known)
    const agent = imageAgent(images,turn,candidates,root)
    const count = turn.selected ? 1 : candidates.length
    // 视觉结果直接交给用户，不回流为工具指令、对话历史或长期记忆。
    async function observe(read:(db:PoolClient,signal:AbortSignal)=>Promise<string|Buffer[]>) {
      const bytes = await store.transaction(binding,async db=>{
        await memoryStore(db,employee,randomUUID()).lock()
        if (revision!==await activeRevision(db,employee)) return changed
        const data=await read(db,signal)
        if (typeof data==='string') return data
        if (!await registerUsage(db,employee,eventKey,visionTemplateVersion,2)) throw Error('重复的识图请求')
        signal.throwIfAborted()
        return data
      })
      if(typeof bytes==='string') return bytes
      const observation:Observation = await measureModel(chatModel,'vision',false,
        ()=>analyzeImage(key,bytes[0],text,request,signal,bytes.slice(1)),result=>!!result.description)
        .catch(()=>({inputTokens:null,outputTokens:null}))
      return store.transaction(binding,async db=>{
        await memoryStore(db,employee,randomUUID()).lock()
        await settleUsage(db,employee,eventKey,observation,!!observation.description,2)
        if (revision!==await activeRevision(db,employee)) return changed
        return observation.description ?? '未能可靠识别原图，本次没有生图，也不会自动重发。'
      })
    }
    function finish(answer: string,target?:ReportTarget) {
      signal.throwIfAborted()
      history.add(turn,revision,answer,query.focus(target))
      return answer
    }
    for (let step = 1; step <= maxChatSteps; step++) {
      if (step > 1) {
        // 进度回调可能断开连接或改变授权。再次核实后才登记即将发出的步骤。
        signal.throwIfAborted()
        const ready = await store.transaction(binding,async db => {
          await memoryStore(db,employee,randomUUID()).lock()
          if (revision !== await activeRevision(db,employee)) return false
          signal.throwIfAborted()
          if (!await registerUsage(db,employee,eventKey,chatTemplateVersion,step)) throw Error('重复的模型步骤')
          signal.throwIfAborted()
          return true
        })
        if (!ready) return changed
      }
      let result: Completion
      try {
        signal.throwIfAborted()
        result = await measureModel(chatModel,'chat',false,
          () => completeChat(key,text,rules,pairs,signal,request,count,{messages:trace,access:query.access(),memory:query.memoryAccess(),follow:!!focusKey,imageTools:agent.names,references:turn.selected?1+(turn.additional?.length??0):0}),accepted)
      } catch {
        // 可能已经计费。只保存未核实状态，不重试或转发异常正文。
        result = {inputTokens:null, outputTokens:null}
      }
      // 先独立结算本步。工具失败、取消或下一步无法登记时仍保留已发生的用量。
      const unchanged = await store.transaction(binding,async db => {
        await memoryStore(db,employee,randomUUID()).lock()
        await settleUsage(db,employee,eventKey,result,accepted(result),step)
        const valid = revision === await activeRevision(db,employee)
        if (valid && !signal.aborted && result.answer && result.applied?.length) await query.adopt(db,result.applied)
        return valid
      })
      if (!unchanged) return changed
      signal.throwIfAborted()
      const tools = result.tools
      if (tools && step < maxChatSteps) {
        const replies = await store.transaction(binding,async db => {
          await memoryStore(db,employee,randomUUID()).lock()
          if (revision !== await activeRevision(db,employee)) return
          const output = await query.run(db,tools,signal)
          signal.throwIfAborted()
          return output
        })
        if (!replies) return changed
        // 事务提交后才通知工作区。查询过程不作为对话历史送回模型。
        for (const event of replies.progress) if (!signal.aborted) progress?.(event)
        if (replies.done) return finish(replies.done)
        trace.push(...replies.messages)
        continue
      }
      // 模型可能跳过工具，直接复述旧状态或要求生成。结算本步后仅提示未核实，不执行、不回写历史。
      if (step === 1 && (result.answer || result.image) && (focusKey || requiresImageEvidence(text,count > 0))) {
        return query.report()
      }
      if (!textOnly && result.image && turn.source && step === 1) {
        const reply = await agent.execute(result.image,signal,observe)
        if (result.image.name==='analyze_image') return reply
        history.add(turn,revision,'已处理图片请求，实际可用图片由当前会话决定。')
        return reply
      }
      if (result.report) return finish(query.report(result.report.target),result.report.target)
      if (result.answer) return finish(result.answer)
      break
    }
    // 交给入口输出 503 或流式错误终帧，避免把服务故障当成成功的聊天内容。
    throw Error(unavailable)
  }
  // 断电、撤权等情况可能中断回写。仅在本人授权有效时结转过期登记，不补发或推断费用。
  async function sweep() {
    history.sweep()
    const binding = await store.current()
    if (!binding) return
    await store.transaction(binding,db => db.query(`UPDATE app.chat_usage SET status_code=$2
      WHERE employee_id=$1 AND status_code=$3 AND created_at<now()-interval '5 minutes'`,
      [binding.employeeId,ChatStatus.Unconfirmed,ChatStatus.Registered]))
  }
  return {respond,sweep}
}
