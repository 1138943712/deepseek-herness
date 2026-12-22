import { homedir } from 'node:os'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { MemoryEngine } from './engine.js'
import { rank } from './recall.js'
import { MemoryStore } from './store.js'

export const name = 'personal-memory'
export const inject = ['llm', 'tools']

export const Config = z.object({
  path: z.string().description('数据库路径，默认 $DSH_HOME/personal-memory/memory.db'),
  provider: z.string().description('提取模型的 provider，与 model 同时填写；默认沿用当前对话模型'),
  model: z.string(),
  blockedTerms: z.array(z.string()).default([]).description('含这些词的句子不入库，例如客户名、供应商名'),
  maxItems: z.number().step(1).min(1).max(20).default(6),
  maxChars: z.number().step(1).min(200).max(8000).default(1200),
  recallWaitMs: z.number().step(1).min(0).max(30_000).default(3000).description('回答前最多等待上一条反馈整理完成的时间'),
  timeoutMs: z.number().step(1).min(1000).max(300_000).default(60_000),
})

const textOf = content => content.filter(block => block.type === 'text').map(block => block.text).join('\n')

const MEMORY_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true }, rule: { type: 'string', required: true }, scene: { type: 'string', required: true },
    status: { type: 'string', required: true }, version: { type: 'number', required: true },
    support: { type: 'number', required: true }, recallCount: { type: 'number', required: true },
  },
}
const view = ({ id, rule, scene, status, version, support, recallCount }) => ({ id, rule, scene, status, version, support, recallCount })

export function apply(ctx, config) {
  if (Boolean(config.provider) !== Boolean(config.model)) throw new Error('personal-memory: provider 与 model 必须同时填写')
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const store = new MemoryStore(config.path || join(home, 'personal-memory', 'memory.db'))
  const engine = new MemoryEngine(store, extract, {
    ...config, onError: error => ctx.logger?.warn(`personal-memory: 整理失败，将重试：${error?.code ?? error?.name ?? 'Error'}`),
  })
  const sessions = new Map()

  ctx.effect(() => () => {
    engine.abort.abort()
    store.close()
  })

  async function extract(system, input, job, signal) {
    const route = config.provider ? { provider: config.provider, model: config.model } : job.payload.route
    const limit = AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)])
    const call = await ctx.llm.prepareCall({ ...route, maxTokens: 4000 }, limit)
    const assembler = new BlockAssembler()
    const messages = [createUserMessage({ content: [{ type: 'text', text: input }], source: { kind: 'personal-memory' } })]
    for await (const chunk of call.stream({ ...call.config, system, messages, purpose: 'personal-memory', signal: limit })) {
      limit.throwIfAborted()
      assembler.push(chunk)
    }
    if (assembler.finish.kind !== 'stop') throw new Error(`提取模型未正常结束：${assembler.finish.kind}`)
    return textOf(assembler.blocks())
  }

  function stateOf(session) {
    let state = sessions.get(session.id)
    if (!state) sessions.set(session.id, state = { injected: new Set(), assistant: '', turn: undefined })
    return state
  }

  const isPersonal = session => session.header.origin !== 'subagent' && !session.header.delegationDepth

  ctx.on('agent/pre-step', async ({ agent, turn, signal, modelSelection }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || !isPersonal(agent.session)) return decision
    const text = decision.messages.filter(m => m.source.kind === 'user').map(m => textOf(m.content)).join('\n').trim()
    if (!text) return decision
    try {
      await waitFor(engine.drain(), config.recallWaitMs, signal)
      if (signal.aborted || engine.abort.signal.aborted) return decision
      const state = stateOf(agent.session)
      const recalled = engine.recall(text)
      const route = { provider: modelSelection.provider, model: modelSelection.model }
      if (state.turn?.number === turn) {
        state.turn.text += `\n${text}`
        state.turn.recalled = [...new Set([...state.turn.recalled, ...recalled.map(m => m.id)])]
      } else {
        state.turn = { number: turn, text, assistant: state.assistant, recalled: recalled.map(m => m.id), route }
      }
      const context = engine.inject(recalled, state.injected)
      if (!context) return decision
      const message = createUserMessage({ content: [{ type: 'text', text: context }], source: { kind: 'personal-memory', form: 'recall' } })
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      ctx.logger?.warn(`personal-memory: 召回失败，本轮不使用记忆：${error?.code ?? error?.name}`)
      return decision
    }
  })

  ctx.on('session/event', (session, event) => {
    if (!sessions.has(session.id)) return
    const state = sessions.get(session.id)
    if (event.type === 'assistant/message') state.assistant = textOf(event.data.message.content) || state.assistant
    if (event.type === 'compaction/end' && !event.data.error) state.injected.clear()
    if (event.type === 'turn/end' && state.turn?.number === event.data.turn) {
      const { number, ...turn } = state.turn
      state.turn = undefined
      if (engine.capture({ event: `${session.id}:${number}`, session: session.id, ...turn })) void engine.drain()
    }
  })

  ctx.on('session/disposed', session => { sessions.delete(session.id) })

  ctx.tools.register(defineTool({
    name: 'memory_list',
    description: '查看当前用户的个人记忆和统计。用户问“你记住了什么”或要核对、删除某条记忆时使用。相关记忆会自动提供，日常任务不必调用。',
    parameters: { query: { type: 'string', description: '按任务或关键词筛选；省略则列出最近确认的记忆' } },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          memories: { type: 'array', items: MEMORY_SCHEMA, required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: [value.summary, ...value.memories.map(m => `[${m.id}] ${m.rule}（适用：${m.scene}；${LABELS[m.status]}；第 ${m.version} 版；使用 ${m.recallCount} 次）`)].join('\n') }],
    },
    async execute({ query }) {
      const all = store.list('active', 'candidate', 'dormant')
      const memories = (query ? rank(query, all, { now: Date.now() }).map(e => e.memory) : all).slice(0, 50).map(view)
      const s = store.stats()
      const summary = `生效 ${s.active} 条，待观察 ${s.candidate} 条，停用 ${s.dormant} 条。`
        + `近 7 天用到记忆 ${s.last7Days.recalledTurns} 轮，仍重复犯错 ${s.last7Days.repeatedMistakes} 轮；`
        + `前 7 天分别为 ${s.previous7Days.recalledTurns} 轮和 ${s.previous7Days.repeatedMistakes} 轮。`
      return { memories, summary }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'memory_forget',
    description: '永久删除一条个人记忆及其历史版本。仅在用户明确要求忘记时使用，先用 memory_list 找到 id。',
    parameters: { id: { type: 'string', required: true, description: '记忆 id，例如 m1a2b3c4d5e' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { deleted: { type: 'number', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.deleted ? '已删除这条记忆及其历史版本。' : '没有找到这条记忆，未删除任何内容。' }],
    },
    async execute({ id }) { return { deleted: store.forget(id) } },
  }))
}

const LABELS = { active: '生效', candidate: '待观察', dormant: '停用' }

function waitFor(work, ms, signal) {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    work.then(done, done)
  })
}
