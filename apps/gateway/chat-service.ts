import type { PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import { MemoryStatus } from '../../packages/contracts/memory-codes.ts'
import type { Reference } from '../../packages/contracts/memory.ts'
import { digest, memoryStore, type EventKey } from './memory-store.ts'
import { blockedChat, chatModel, chatTemplateVersion, completeChat, type Completion, type Pair, type Usage } from './deepseek-chat.ts'
import { measureModel } from './monitor-model.ts'
import type { Binding, Store } from './store.ts'
import type { ImageApi } from './image-api.ts'
import type { MessageKey } from '../../packages/contracts/image.ts'

export interface Turn extends EventKey {
  text: string; binding: Binding; refs: Reference[]; omitHistory: boolean; source?: MessageKey; selected?: string
}
interface Conversation { revision: string; expires: number; pairs: Pair[] }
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
  function add(turn: Turn, revision: string, answer: string) {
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
    chats.set(id,{revision,pairs,expires:now()+ttl})
  }
  return { get, add, sweep }
}

export const unavailable = 'DeepSeek 对话未完成，请核对本轮状态。系统不会自动重发。'

export function localNotice(text: string, pureText: boolean, key: string): string | undefined {
  if (!pureText) return '普通对话只接收文字，本轮未向 DeepSeek 发送附件或消息。'
  if (!text.trim()) return '请输入 1 至 2000 字的纯文本，本轮未调用 DeepSeek。'
  if (blockedChat(text,key)) return '消息可能包含凭据或隐私数据，请移除后再发送。本轮没有外发对话。'
}

async function activeRevision(db: PoolClient, employee: string) {
  const version = await db.query<{revision:string}>(`SELECT coalesce(string_agg(
    memory_id::text || ':' || version_no::text, ',' ORDER BY memory_id),'') AS revision
    FROM app.memory_version WHERE employee_id=$1 AND status_code=$2`,[employee,MemoryStatus.Active])
  return digest(version.rows[0].revision)
}

export async function registerUsage(db:PoolClient,employee:string,event:string,version:number) {
  const result=await db.query(`INSERT INTO app.chat_usage
    (employee_id,event_key,model_id,template_version,status_code) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT DO NOTHING`,[employee,event,chatModel,version,ChatStatus.Registered])
  return result.rowCount===1
}

export async function settleUsage(db:PoolClient,employee:string,event:string,usage:Usage,success:boolean) {
  const updated=await db.query(`UPDATE app.chat_usage SET status_code=$3,input_tokens=$4,output_tokens=$5
    WHERE employee_id=$1 AND event_key=$2 AND status_code=$6`,[employee,event,
    success ? ChatStatus.Completed : ChatStatus.Unconfirmed,usage.inputTokens,usage.outputTokens,ChatStatus.Registered])
  if(updated.rowCount!==1) throw Error('模型用量未确认')
}

export function chatService(store: Store, key: string, images: ImageApi, invoke = completeChat) {
  const history = recentChat()
  async function respond(turn: Turn, signal: AbortSignal): Promise<string> {
    const { binding, eventKey, text } = turn
    const employee = binding.employeeId
    const notice = localNotice(text,true,key)
    if (notice) return notice
    signal.throwIfAborted()
    const permit = await store.transaction(binding, async db => {
      const memory = memoryStore(db,employee,randomUUID())
      await memory.lock()
      const rules: string[] = []
      for (const ref of turn.refs) {
        const match = (await memory.current(ref.memoryId)).find(x => x.versionNo === ref.versionNo)
        if (match?.statusCode === MemoryStatus.Active) rules.push(match.ruleText)
      }
      // 只比较版本，不持久化规则正文或会话历史。删除、停用或替换后不沿用旧答复。
      const revision = await activeRevision(db,employee)
      if (!await registerUsage(db,employee,eventKey,chatTemplateVersion)) return
      const candidates = await images.candidates(db,binding,turn.sessionKey)
      return { rules, revision, candidates }
    })
    if (!permit) return '本条消息已处理，不会重复提交。'
    const {rules,revision,candidates} = permit
    let result: Completion = { inputTokens:null, outputTokens:null }
    try {
      signal.throwIfAborted()
      result = await measureModel(chatModel,'chat',false,
        () => invoke(key,text,rules,history.get(turn,revision),signal,fetch,turn.selected ? 1 : candidates.length),
        value => !!value.answer || !!value.image)
    } catch {
      // 可能已经计费。只保存未核实状态，不重试或转发异常正文。
      result = {inputTokens:null, outputTokens:null}
    }
    // 等待模型期间不占用连接。交付前再次验证原授权，旧授权不得读取结果。
    const unchanged = await store.transaction(binding,async db => {
      await memoryStore(db,employee,randomUUID()).lock()
      await settleUsage(db,employee,eventKey,result,!!(result.answer || result.image))
      return revision === await activeRevision(db,employee)
    })
    if (!unchanged) return '本轮对话期间记忆已变更，已隐藏旧回答。请重新提问。'
    if (signal.aborted) return unavailable
    if (result.image && turn.source) {
      const reply = await images.fromChat(binding,turn.source,text,result.image,candidates,signal,turn.selected)
      // 仅保留语义，后续模型看不到任务号、素材编号、图片及服务商回执。
      history.add(turn,revision,'已处理图片请求，实际可用图片由当前会话决定。')
      return reply
    }
    if (!result.answer) return unavailable
    history.add(turn,revision,result.answer)
    return result.answer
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
