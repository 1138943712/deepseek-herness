import { MemoryEngine } from '../src/engine.js'
import { buildInput, parse, SYSTEM } from '../src/extract.js'
import { MemoryStore } from '../src/store.js'
import { answers, extraction } from './cases.js'

const key = process.env.DEEPSEEK_API_KEY
const base = process.env.EVAL_BASE_URL ?? 'https://api.deepseek.com'
const model = process.env.EVAL_MODEL ?? 'deepseek-flash'
if (!key) {
  console.error('需要设置 DEEPSEEK_API_KEY')
  process.exit(2)
}

async function chat(system, user) {
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, max_tokens: 4000, messages: [...system ? [{ role: 'system', content: system }] : [], { role: 'user', content: user }] }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`模型请求失败：HTTP ${response.status}`)
  return (await response.json()).choices[0].message.content
}

let correct = 0
let falseMemories = 0
for (const { text, assistant = '', memories = [], expect } of extraction) {
  let actual
  try {
    const { items } = parse(await chat(SYSTEM, buildInput({ text, assistant, memories })), { text, memories })
    actual = items.map(i => `${i.action}:${i.strength}`)
  } catch (error) {
    actual = [`错误 ${error.message}`]
  }
  const ok = actual.join() === expect.join()
  correct += ok
  if (!expect.length && actual.length) falseMemories++
  if (!ok) console.log(`筛选不符  ${text}\n  期望 ${expect.join() || '不记'}，实际 ${actual.join() || '不记'}`)
}

let without = 0
let withMemory = 0
for (const { teach, task, check } of answers) {
  const store = new MemoryStore(':memory:')
  const engine = new MemoryEngine(store, chat, { onError: error => console.log(`整理失败  ${error.message}`) })
  engine.capture({ event: 'teach', session: 'day-1', text: teach })
  await engine.drain()
  const context = engine.inject(engine.recall(task), new Set())
  const [plain, helped] = await Promise.all([chat('', task), chat('', context ? `${task}\n\n${context}` : task)])
  without += check(plain)
  withMemory += check(helped)
  if (!check(helped)) console.log(`有记忆仍未做对  ${task}\n  ${context ? '已召回' : '未召回'}：${helped.slice(0, 120)}`)
  store.close()
}

const negatives = extraction.filter(c => !c.expect.length).length
console.log(`筛选正确 ${correct}/${extraction.length}，误记 ${falseMemories}/${negatives}`)
console.log(`无记忆做对 ${without}/${answers.length}，有记忆做对 ${withMemory}/${answers.length}`)
process.exitCode = correct / extraction.length >= 0.85 && falseMemories === 0 && withMemory > without ? 0 : 1
