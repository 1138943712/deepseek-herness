import { readFileSync } from 'node:fs'

export const endpoint = 'https://api.deepseek.com/chat/completions'
const maxResponseBytes = 64 * 1024

export function validKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/u.test(value)
}

export interface DeepSeekKeys { review?: string; chat?: string }

/** 同一个只读凭据，两个用途分别授权。旧配置没有聊天开关时不外发对话。 */
export function readDeepSeek(path = '/run/secrets/deepseek'): DeepSeekKeys {
  try {
    const content = readFileSync(path, 'utf8')
    if (content.length > 8192) return {}
    const values = new Map<string, string>()
    for (const line of content.split(/\r?\n/u)) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue
      const match = /^(DEEPSEEK_API_KEY|DEEPSEEK_MEMORY_ENABLED|DEEPSEEK_CHAT_ENABLED)=([A-Za-z0-9_-]*)$/u.exec(line)
      if (!match || values.has(match[1])) return {}
      if (match[1] !== 'DEEPSEEK_API_KEY' && !['true','false'].includes(match[2])) return {}
      values.set(match[1], match[2])
    }
    const key = values.get('DEEPSEEK_API_KEY')
    if (!validKey(key)) return {}
    const keys: DeepSeekKeys = {}
    if (values.get('DEEPSEEK_MEMORY_ENABLED') === 'true') keys.review = key
    if (values.get('DEEPSEEK_CHAT_ENABLED') === 'true') keys.chat = key
    return keys
  } catch {
    return {}
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export async function readResponse(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel()
    return
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxResponseBytes) {
        await reader.cancel()
        return
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
}
