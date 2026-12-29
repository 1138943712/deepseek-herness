import { connectorQuery, runConnector } from './connector-agent.ts'
import { localOnly } from './project-edit.ts'
import { plannedReference, referenceHelp, referenceTemplateVersion } from './reference-agent.ts'
import { teamRuntime } from './team-runtime.ts'
import { rosterInput } from './task-context.ts'
import { autoBriefRoute } from './team-route.ts'
import { runWriting } from './team-writing.ts'
import { teamInstruction } from './team-instruction.ts'
import { runTask } from './task-agent.ts'
import { recordAgentStep } from './agent-settings-runtime.ts'
import { RunPaused,waitAtCheckpoint,UnverifiedTask, policyCurrent, activeRevision, closeRun, dispatch, persistStep, settleRunStop, type AgentLease } from './agent-recovery.ts'
import { RunStage } from '../../packages/contracts/agent-recovery.ts'
import type { PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import type { ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { followReference, lookupPolicy, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { outsideLookup, type LookupFocus, type ReportTarget } from './chat-lookup.ts'
import { MemoryStatus } from '../../packages/contracts/memory-codes.ts'
import { remainingTopics } from './preference-tools.ts'
import { agentTools } from './agent-tools.ts'
import { memoryDirectives, priorTaskData, type Scope } from '../../packages/contracts/memory-rules.ts'
import type { Memory, Reference } from '../../packages/contracts/memory.ts'
import { digest, memoryStore, type EventKey } from './memory-store.ts'
import { batchHelp, batchPrompts } from './intent-route.ts'
import { batchTemplateVersion, blockedChat, chatModel, chatTemplateVersion, completeChat, type Completion, type Pair, type Usage } from './deepseek-chat.ts'
import { measureModel } from './monitor-model.ts'
import { maxChatSteps, type ToolMessage } from './chat-tools.ts'
import type { Binding, Store } from './store.ts'
import { imageAgent } from './image-agent.ts'
import { analyzeImage, visionTemplateVersion, type Observation } from './deepseek-vision.ts'
import type { ImageApi } from './image-api.ts'
import type { MessageKey } from '../../packages/contracts/image.ts'

export interface Turn extends EventKey {
  text: string; binding: Binding; refs: Reference[]; omitHistory: boolean; source?: MessageKey; selected?: string; additional?:string[]; aspectRatio?:import('../../packages/contracts/image-options.ts').AspectRatio
  lease?:AgentLease
  anchor?:string|null
  project?:{brief:string;parentId?:string;draft?:string;restore?:string;comparison?:string;resume?:boolean;blocked?:boolean}
  styles?:string[]
  resumed?:boolean
  scope?: Scope
  previousEventKey?: string
  prior?: {eventId:string;hash:string}
  taskData?:string
  recoveryVersion?:2|3
  policy?:import('../../packages/contracts/agent-settings.ts').AgentPolicy
  task?:import('./task-context.ts').TaskContext
  sources?:{eventId:string;hash:string}[]
  verifySource?:()=>Promise<void>
}
interface Conversation { revision: string; expires: number; pairs: Pair[]; eventKey:string; material?:{eventId:string;text:string}; focus?:LookupFocus }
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
  // 仅把相邻、同一身份和版本下的用户数量材料用于订单追问。断点只保存原事件引用及摘要。
  function prepareTask(turn:Turn,revision:string) {
    if(turn.resumed || turn.prior || !turn.previousEventKey || !turn.source || !needsOrderData(turn.text)) return
    const chat=chats.get(index(turn))
    if(!chat?.material || chat.expires<=now() || chat.revision!==revision || chat.eventKey!==turn.previousEventKey) return
    const {eventId,text}=chat.material
    const {sessionId}=turn.source
    if(digest('chat',sessionId,eventId)!==chat.eventKey || turn.eventKey===chat.eventKey) return
    const data=priorTaskData(text)
    if(!data) return
    turn.taskData=data
    turn.prior={eventId,hash:digest(sessionId,eventId,text)}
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
    const material=turn.source && !focus && !turn.selected && !turn.taskData
      ? {eventId:turn.source.sourceMessageId,text:turn.text} : undefined
    chats.set(id,{revision,pairs,material,expires:now()+ttl,eventKey:turn.eventKey,focus})
  }
  return { get, add, previous, sweep, prepareTask }
}

function needsOrderData(text:string) {
  const policy=memoryDirectives(text)
  if(policy.inquiry || policy.discardHistory || priorTaskData(text) ||
    /(?:\d+|[零一二三四五六七八九十百千两]+)\s*(?:盒|件|份|单(?!位)|台|袋|支|本|张|套|箱|包|只|瓶|个|杯|双|条)|图片|生图|查图|新一批|新订单|换一批/u.test(text)) return false
  return /(?:上面|以上|刚才|前面|如上|之前|这些|那几|这几|这两|那两|上条|前文|上一条|接着|继续|上述|上文).{0,16}(?:订单|数量|清单|合计|汇总|统计|几盒|多少|整理|笔|数据)/u.test(text)
    || /(?:整理|统计|汇总|算[算一下]*|排列).{0,10}(?:订单|数量|清单)|(?:订单|清单).{0,10}(?:整理|统计|合计|排列)/u.test(text)
}

export const unavailable = 'DeepSeek 对话未完成，请核对本轮状态。系统不会自动重发。'

const rosterNotice='请去掉清单中的个人资料后再试，本轮没有外发。'

export function localNotice(text: string, pureText: boolean, key: string): string | undefined {
  if (!pureText) return '普通对话只接收文字，本轮未向 DeepSeek 发送附件或消息。'
  if (!text.trim()) return '请输入 1 至 2000 字的纯文本，本轮未调用 DeepSeek。'
  if (localOnly(text)) return '本轮要求仅限本地处理，已停止模型请求。可在文件分析中离线筛选并下载报告。'
  if (blockedChat(text,key)) return '消息可能包含凭据或隐私数据，请移除后再发送。本轮没有外发对话。'
  if (rosterInput(text)) return rosterNotice
  if (lookupPolicy(text)==='outside') return outsideLookup
}

export async function registerUsage(db:PoolClient,employee:string,event:string,version:number,step=1) {
  const result=await db.query(`INSERT INTO app.chat_usage
    (employee_id,event_key,model_id,template_version,status_code,step_no) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT DO NOTHING`,[employee,event,chatModel,version,ChatStatus.Registered,step])
  return result.rowCount===1
}

export async function settleUsage(db:PoolClient,employee:string,event:string,usage:Usage,success:boolean,step=1) {
  const updated=await db.query(`UPDATE app.chat_usage SET status_code=$3,input_tokens=$4,output_tokens=$5,
    cache_hit_tokens=$8,cache_miss_tokens=$9,price_version=$10,estimated_cost=$11,provider_request_id=$12
    WHERE employee_id=$1 AND event_key=$2 AND status_code=$6 AND step_no=$7`,[employee,event,
    success ? ChatStatus.Completed : ChatStatus.Unconfirmed,usage.inputTokens,usage.outputTokens,ChatStatus.Registered,step,
    usage.meter?.hit??null,usage.meter?.miss??null,usage.meter?.priceVersion??null,
    usage.meter?.estimatedCost??null,usage.meter?.providerRequestId??null])
  if(updated.rowCount!==1) throw Error('模型用量未确认')
}

const changed = '本轮对话期间记忆已变更，已隐藏旧回答。请重新提问。'
const accepted = (result: Completion) => !!(result.answer || result.image || result.tools || result.report)

export function chatService(store: Store, key: string, images: ImageApi, request: typeof fetch = fetch, root='/opt/private-assets') {
  const history = recentChat()
  async function respond(turn: Turn, client: AbortSignal, progress?: (event: ChatProgress) => void): Promise<string> {
    const deadline=performance.now()+(turn.lease?.remaining??0)
    try {
      return await respondUnchecked(turn,client,progress)
    } catch(error) {
      // 预占事务已整体回滚。仅保留已有进度的任务，额度不足时不自动重发。
      if(!turn.lease || !turn.policy || turn.recoveryVersion!==3 || !error || typeof error!=='object' ||
        !('code' in error) || error.code!=='P7B01') throw error
      const remaining=()=>Math.max(0,Math.floor(deadline-performance.now()))
      if(turn.lease.step>1 && remaining()>0) {
        client.throwIfAborted()
        await turn.verifySource?.()
        const events=await store.transaction(turn.binding,async db=>{
          await memoryStore(db,turn.binding.employeeId,randomUUID()).lock()
          const paused=await waitAtCheckpoint(db,turn,500,remaining())
          await recordAgentStep(db,turn.eventKey,turn.lease!.step,'budget')
          return paused
        })
        for(const event of events) progress?.(event)
        throw new RunPaused()
      }
      const runtime=teamRuntime({store,turn,key,request,signal:client,remaining,progress})
      return runtime.decline('本次请求超出单任务或当日文字预算，已停止。未发出本批请求。','budget')
    }
  }
  async function respondUnchecked(turn: Turn, client: AbortSignal, progress?: (event: ChatProgress) => void): Promise<string> {
    const budget=turn.lease?.remaining ?? 50_000
    const deadline=performance.now()+budget
    const remaining=()=>Math.max(0,Math.floor(deadline-performance.now()))
    const signal = AbortSignal.any([client, AbortSignal.timeout(budget)])
    const { binding, eventKey, text } = turn
    const employee = binding.employeeId
    const notice = localNotice(text,true,key)
    if (notice && turn.resumed) throw new UnverifiedTask(notice)
    // 新消息在分配任务前返回。已经持有租约的文字请求仍需保存终态回执。
    if(notice===rosterNotice && turn.recoveryVersion===3 && turn.lease && !turn.selected)
      return teamRuntime({store,turn,key,request,signal,remaining,progress}).decline(notice,'forbidden')
    if (notice) return notice
    if(connectorQuery(text)) return runConnector({store,turn,key,request,signal,remaining,progress})
    if(turn.project) {
      if(!turn.lease || !turn.verifySource || !turn.policy || turn.recoveryVersion!==3) throw new UnverifiedTask()
      const context={store,turn,key,request,signal,remaining,progress}
      if(turn.project.blocked) return teamRuntime(context).decline(
        '没有找到可操作的本人版本或条件。请在任务中心的项目中心选择版本，核对修改要求或待办名称。','missing_context')
      const {restore,brief,comparison,resume}=turn.project
      const reply=restore??comparison
      if(!reply) return runWriting(context,resume?brief+'。在上一版基础上接续未完成事项，保留已有约束，不推测实际完成情况。':brief,'assess')
      const event:ChatProgress={kindCode:50,operationCode:comparison?50:380,phaseCode:20}
      await turn.verifySource()
      await store.transaction(binding,async db=>{
        await memoryStore(db,employee,randomUUID()).lock()
        if(turn.lease?.step!==1 || !await policyCurrent(db,turn) ||
          turn.lease.revision!==await activeRevision(db,employee)) throw new UnverifiedTask()
        signal.throwIfAborted()
        await recordAgentStep(db,eventKey,1,'local_result')
        await persistStep(db,turn,1,remaining(),{answer:reply,events:[event]})
      })
      if(!signal.aborted) progress?.(event)
      return reply
    }
    const reference=plannedReference(turn)
    if(reference==='clarify') return referenceHelp
    const batch=reference?undefined:batchPrompts(text,turn.selected)
    if(batch && (!batch.length || !turn.source || turn.lease || turn.resumed || turn.task || turn.additional?.length ||
      turn.refs.length || !turn.omitHistory || turn.recoveryVersion!==3 || !turn.policy || turn.policy.maxSteps<2)) return batchHelp
    const brief=teamInstruction(text)
    if(brief!==undefined && !turn.task) {
      if(!turn.lease || turn.recoveryVersion!==3) return '当前会话不支持协作，请刷新页面后再试。'
      return runWriting({store,turn,key,request,signal,remaining,progress},brief,'manual')
    }
    // 只在工作区已核验原话且不需要记忆、图片或历史来源时进入自动文字分工。
    if(!turn.task && turn.lease && turn.recoveryVersion===3 && turn.verifySource && turn.source && turn.omitHistory &&
      !turn.refs.length && !turn.sources?.length && !turn.prior && !turn.taskData && !turn.selected &&
      !turn.additional?.length && !turn.aspectRatio && turn.policy) {
      const route=autoBriefRoute(text)
      const context={store,turn,key,request,signal,remaining,progress}
      if(route) return runWriting(context,text,route)
    }
    const textOnly = lookupPolicy(text)==='disabled'
    const noPrior=!!batch || !!reference && !!turn.selected || memoryDirectives(text).discardHistory
    signal.throwIfAborted()
    const policy=turn.policy
    const limit=policy?.maxSteps??maxChatSteps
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
      if(turn.lease && (revision!==turn.lease.revision || known.length!==turn.refs.length)) throw new UnverifiedTask(changed)
      async function clarify(answer:string) {
        await persistStep(db,turn,turn.lease?.step??1,remaining(),{answer})
        return {clarify:answer}
      }
      if(!await policyCurrent(db,turn)) throw new UnverifiedTask()
      if(policy?.memoryEnabled===false && memoryDirectives(text).inquiry) return clarify('管理员已关闭本轮个人记忆查询。')
      if(turn.task) return {known,revision,candidates:[],focusKey:undefined,
        available:policy?.memoryEnabled?await remainingTopics(memory,turn,known):[]}
      if(!noPrior && turn.recoveryVersion!==3) history.prepareTask(turn,revision)
      const reference = followReference(text)
      const focusKey = noPrior ? undefined : turn.lease?.focusKey ?? (reference && history.previous(turn,revision)?.[reference])
      if (reference==='other' && !focusKey) return clarify('无法确定另一张图片。请说明要查当前会话的最新一条，还是上一条。')
      const candidates = textOnly || noPrior ? [] : await images.candidates(db,binding,turn.sessionKey,
        requiresImageEvidence(text,true) ? '' : text)
      signal.throwIfAborted()
      if (reference==='current' && !focusKey && candidates.length && /它|那张|这张/u.test(text)) {
        return clarify('无法确定你指的图片。请说明要查当前会话的最新一条，还是上一条。')
      }
      return { known, revision, candidates, focusKey, available:focusKey?undefined:await remainingTopics(memory,turn,known) }
    })
    if ('clarify' in permit) return permit.clarify
    const {known,revision,candidates,focusKey} = permit
    const rules=known.map(row=>row.ruleText)
    const pairs = reference || noPrior || turn.task || policy?.memoryEnabled===false || textOnly || focusKey || turn.taskData || needsOrderData(text) ? [] : history.get(turn,revision)
    const trace: ToolMessage[] = []
    const query = agentTools(images,binding,turn,focusKey,known,permit.available,limit,batch||reference?false:policy?.memoryEnabled,policy?.tools.get_preference)
    if(turn.task && policy && turn.lease) return runTask(store,turn,query,key,request,signal,remaining,progress)
    const agent = imageAgent(images,turn,candidates,root)
    const missing=agent.preflight()
    if(missing) return missing
    const count = turn.selected ? 1 : candidates.length
    const directMemory=known.length && !focusKey && !agent.names.length && !requiresImageEvidence(text,true)
      ? {topics:[],indexes:[],supplied:[],inquiry:false} : undefined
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
    const start=turn.lease?.step ?? 1
    for (let step = start; step <= limit; step++) {
      signal.throwIfAborted()
      // 工作区的取消记录先于通知落盘。核对放在事务外，随后登记与领取步骤仍是同一事务。
      if(turn.lease) turn.lease.step=step
      await turn.verifySource?.()
      signal.throwIfAborted()
      const ready = await store.transaction(binding,async db => {
        await memoryStore(db,employee,randomUUID()).lock()
        if (revision !== await activeRevision(db,employee)) return 'changed'
        if(!await policyCurrent(db,turn)) throw new UnverifiedTask()
        if (turn.resumed && step===start) {
          const {rows}=await db.query(`SELECT step_no,status_code,template_version,model_id FROM app.chat_usage
            WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[employee,eventKey])
          if(rows.length!==step-1 || rows.some((row,i)=>row.step_no!==i+1 || row.status_code!==ChatStatus.Completed
            || row.template_version!==chatTemplateVersion || row.model_id!==chatModel)) throw new UnverifiedTask('原步骤无法核实')
          if (step>1) trace.push(...await query.restore(db,turn.lease?.checkpoint,signal))
        }
        signal.throwIfAborted()
        if (!await registerUsage(db,employee,eventKey,reference?referenceTemplateVersion:batch?batchTemplateVersion:chatTemplateVersion,step)) return 'duplicate'
        await dispatch(db,turn,step)
        signal.throwIfAborted()
        return 'ok'
      })
      if (ready==='changed') return changed
      if (ready==='duplicate' && turn.resumed) throw new UnverifiedTask('重复的模型步骤')
      if (ready==='duplicate') return '本条消息已处理，不会重复提交。'
      const started=performance.now()
      let result: Completion
      try {
        signal.throwIfAborted()
        result = await measureModel(chatModel,'chat',false,
          () => completeChat(key,text,rules,pairs,signal,request,count,{policy,messages:trace,access:query.access(),taskData:turn.taskData,order:query.orderHint(),
            memory:query.memoryAccess()??directMemory,follow:!!focusKey,imageTools:turn.lease ? [] : agent.names,
            references:turn.selected?1+(turn.additional?.length??0):0}),accepted)
      } catch {
        result = {inputTokens:null, outputTokens:null}
      }
      const tools=result.tools
      const guard=step===1 && (result.answer || result.image) && (focusKey || requiresImageEvidence(text,count>0))
      const lease=turn.lease
      const outcome=await store.transaction(binding,async db=>{
        const memory=memoryStore(db,employee,randomUUID())
        await memory.lock()
        await settleUsage(db,employee,eventKey,result,accepted(result),step)
        if(policy && lease) await recordAgentStep(db,eventKey,step,'model',performance.now()-started)
        if (revision!==await activeRevision(db,employee) || !await policyCurrent(db,turn)) {
          await settleRunStop(db,turn,step,signal,'stale')
          return {invalid:true}
        }
        if (signal.aborted || !accepted(result)) {
          await settleRunStop(db,turn,step,signal,signal.aborted?'timeout':'unconfirmed')
          return {}
        }
        if (tools && step<limit) {
          if(policy && tools.calls.some(call=>!policy.tools[call.name])) throw new UnverifiedTask()
          const began=performance.now()
          const replies=await query.run(db,tools,signal)
          if(policy && lease) for(const call of tools.calls)
            await recordAgentStep(db,eventKey,step,'tool',performance.now()-began,call.name)
          signal.throwIfAborted()
          await persistStep(db,turn,step,remaining(),{answer:replies.done,checkpoint:query.checkpoint(),focusKey,events:replies.progress})
          return {replies}
        }
        // 跳过必要查询的直答不能进入历史，更不能执行写工具。
        const draft=guard ? query.report() : result.report ? query.report(result.report.target) : result.answer
        if(draft) {
          const {answer,used}=guard ? {answer:draft,used:[]} : query.prepareAnswer(draft,result.applied,result.matched)
          signal.throwIfAborted()
          if(!lease) for(const ref of used) await memory.adopt(turn,ref,chatTemplateVersion)
          await persistStep(db,turn,step,remaining(),{answer,used,template:chatTemplateVersion})
          signal.throwIfAborted()
          return {answer}
        }
        // 图片动作沿用原有单据的防重和计量机制，绝不从聊天断点再次提交。
        if(lease) await closeRun(db,binding,lease.marker,RunStage.Invalidated,lease.owner)
        return {}
      }).catch(async error=>{
        // 工具或断点写入失败时仍保全已发生的用量。提交回执丢失时只核对原登记。
        await store.transaction(binding,async db=>{
          const pending=await db.query(`SELECT 1 FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2
            AND step_no=$3 AND status_code=10 FOR UPDATE`,[employee,eventKey,step])
          if(pending.rowCount===1) {
            await settleUsage(db,employee,eventKey,result,accepted(result),step)
            await settleRunStop(db,turn,step,signal,'unconfirmed')
          }
        })
        throw error
      })
      if (outcome.invalid) return changed
      signal.throwIfAborted()
      const {replies,answer}=outcome
      if (replies) {
        for (const event of replies.progress) if (!signal.aborted) progress?.(event)
        if (replies.done) return finish(replies.done)
        trace.push(...replies.messages)
        continue
      }
      if(answer) return guard ? answer : finish(answer,result.report?.target)
      if (!turn.lease && !textOnly && result.image && turn.source && step===1) {
        const reply = await agent.execute(result.image,signal,observe)
        if (result.image.name==='analyze_image') return reply
        history.add(turn,revision,'已处理图片请求，实际可用图片由当前会话决定。')
        return reply
      }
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
  return {respond,sweep,prepareTask:history.prepareTask}
}
