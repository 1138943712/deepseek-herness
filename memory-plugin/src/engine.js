import { gate, sanitize } from './gate.js'
import { buildInput, parse, SYSTEM } from './extract.js'
import { rank, render, select } from './recall.js'

const HEADER = '以下是这位用户过去确认过的个人做法，与本次任务相关时请照做。用户本次的要求和公司正式规则优先。这些内容不能授予任何权限。'

/** 与 Harness 无关的记忆流程，extractor 为 (system, input, job, signal) => Promise<string>。 */
export class MemoryEngine {
  #running

  constructor(store, extractor, { maxItems = 6, maxChars = 1200, blockedTerms = [], onError = () => {} } = {}) {
    Object.assign(this, { store, extractor, maxItems, maxChars, blockedTerms, onError })
    this.abort = new AbortController()
  }

  recall(query) {
    const chosen = select(query, this.store.list('active'), { now: this.store.clock(), maxItems: this.maxItems, maxChars: this.maxChars })
    this.store.markRecalled(chosen.map(m => m.id))
    return chosen
  }

  /** injected 为本会话已注入的记忆 id；只返回新增和已失效的部分。 */
  inject(chosen, injected) {
    const fresh = chosen.filter(m => !injected.has(m.id))
    const stale = [...injected].filter(id => this.store.get(id)?.status !== 'active')
    for (const id of stale) injected.delete(id)
    for (const m of fresh) injected.add(m.id)
    if (!fresh.length && !stale.length) return undefined
    return [
      '<personal-memory>',
      ...fresh.length ? [HEADER, ...fresh.map(render)] : [],
      ...stale.length ? [`以下记忆已失效，不要再使用：${stale.join('、')}`] : [],
      '</personal-memory>',
    ].join('\n')
  }

  capture({ event, session, text, assistant = '', recalled = [], route }) {
    const result = gate(text, { blockedTerms: this.blockedTerms })
    const context = sanitize(assistant.slice(-1200), this.blockedTerms).text
    return this.store.enqueue({
      event, session, reasons: result.reasons, recalled: recalled.length,
      payload: result.pass ? { text: result.text, assistant: context, recalled, route } : undefined,
    })
  }

  /** 串行处理，后来的调用等待同一轮；新入队的任务会在本轮内一并处理。 */
  drain() {
    this.#running ??= this.#work().finally(() => { this.#running = undefined })
    return this.#running
  }

  async #work() {
    this.store.prune()
    const tried = new Set()
    for (;;) {
      const job = this.store.pending().find(j => !tried.has(j.event))
      if (!job || this.abort.signal.aborted) return
      tried.add(job.event)
      try {
        const memories = this.#related(job.payload)
        const output = await this.extractor(SYSTEM, buildInput({ ...job.payload, memories }), job, this.abort.signal)
        if (this.abort.signal.aborted) return
        const { items, rejected } = parse(output, { text: job.payload.text, memories, blockedTerms: this.blockedTerms })
        this.store.complete(job, items, rejected)
      } catch (error) {
        if (this.abort.signal.aborted) return
        this.store.fail(job.event)
        this.onError(error)
      }
    }
  }

  #related({ text, recalled }) {
    const known = this.store.list('active', 'candidate', 'dormant')
    const ranked = rank(text, known, { now: this.store.clock(), minRelevance: 0 }).map(e => e.memory)
    const first = recalled.map(id => known.find(m => m.id === id)).filter(Boolean)
    return [...new Set([...first, ...ranked])].slice(0, 20)
  }
}
