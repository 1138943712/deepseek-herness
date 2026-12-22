const NOISE = /请你?|帮我|帮忙|麻烦|一下|一个|这个|那个|需要|可以|怎么|什么|我们|你们|现在|然后|以后|的|了|吗|呢|吧|把|和|与/g
const DAY = 86_400_000

export function normalize(text) {
  return text.normalize('NFKC').toLowerCase()
}

export function terms(text) {
  const clean = normalize(text).replace(NOISE, ' ')
  const result = new Set(clean.match(/[a-z0-9]+/g) ?? [])
  for (const run of clean.match(/\p{Script=Han}+/gu) ?? []) {
    if (run.length === 1) result.add(run)
    for (let i = 0; i < run.length - 1; i++) result.add(run.slice(i, i + 2))
  }
  return result
}

export function relevance(query, memory) {
  const text = normalize(query)
  const hits = memory.keywords.filter(word => word.length > 1 && text.includes(normalize(word))).length
  const left = terms(query)
  const right = terms(`${memory.title} ${memory.scene} ${memory.rule}`)
  let shared = 0
  for (const term of left) if (right.has(term)) shared++
  const cosine = shared / Math.sqrt(Math.max(1, left.size * right.size))
  return Math.min(1, 0.35 * hits + 1.5 * cosine)
}

export function confidence({ support, against }) {
  return (support + 1) / (support + against + 2)
}

/** 半年不用降到一半权重，最低保留 0.5，不因闲置自动删除。 */
export function freshness(memory, now) {
  const last = Math.max(memory.confirmedAt, memory.recalledAt ?? 0)
  return Math.max(0.5, 0.5 ** (Math.max(0, now - last) / (180 * DAY)))
}

export function rank(query, memories, { now, minRelevance = 0.2 }) {
  return memories
    .map(memory => ({ memory, relevance: Math.max(relevance(query, memory), memory.global ? 0.3 : 0) }))
    .filter(entry => entry.relevance >= minRelevance)
    .map(entry => ({ ...entry, score: entry.relevance * confidence(entry.memory) * freshness(entry.memory, now) }))
    .sort((a, b) => b.score - a.score || a.memory.id.localeCompare(b.memory.id))
}

export function select(query, memories, { now, maxItems, maxChars }) {
  const chosen = []
  let used = 0
  for (const { memory } of rank(query, memories, { now })) {
    if (chosen.length === maxItems) break
    const size = render(memory).length + 1
    if (used + size > maxChars) continue
    chosen.push(memory)
    used += size
  }
  return chosen
}

export function render(memory) {
  return `- [${memory.id}] ${memory.rule}（适用：${memory.global ? '所有任务' : memory.scene}）`
}
