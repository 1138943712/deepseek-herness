import { MemoryKind, MemoryStatus, topicLabels } from './memory-codes.ts'

export interface Reference { memoryId: string; versionNo: number }
export interface Memory extends Reference {
  statusCode: number
  kindCode: number
  topicCode: number
  topic: string
  category: string
  platform: string
  shop: string
  purpose: string
  product: string
  ruleText: string
  supportCount: number
  missCount: number
  useCount: number
  confirmedAt: string
}
export interface Input { text: string; sessionId: string; eventId: string }
export type Mutation = Reference & (
  { action: 'remove' } | { action: 'edit'; ruleText: string } | { action: 'status'; statusCode: number }
)
export interface Page { pageNum: number; pageSize: number; kindCode?: number }
export type MemoryRequest = Mutation | { action:'detail'; memoryId:string } |
  { action:'list'; page:Page } | { action:'add'; input:Input }

export function record(value: unknown): value is Record<string,unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function fields(value: unknown, keys: string[]): value is Record<string,unknown> {
  return record(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k))
}
export function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 2147483647
}
export function memoryId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n
}
export function isMemory(value: unknown): value is Memory {
  return fields(value,['memoryId','versionNo','kindCode','topicCode','topic','statusCode','category','platform',
    'shop','purpose','product','ruleText','supportCount','missCount','useCount','confirmedAt'])
    && memoryId(value.memoryId) && positive(value.versionNo)
    && Object.values(MemoryStatus).some(n => value.statusCode === n)
    && Object.values(MemoryKind).some(n => value.kindCode === n)
    && positive(value.topicCode) && typeof value.topic === 'string' && topicLabels[value.topicCode] === value.topic
    && ['category','platform','shop','purpose','product'].every(k => typeof value[k] === 'string' && value[k].length <= 96)
    && typeof value.ruleText === 'string' && !!value.ruleText.trim() && value.ruleText.length <= 1200
    && ['supportCount','missCount','useCount'].every(k => value[k] === 0 || positive(value[k]))
    && typeof value.confirmedAt === 'string' && Number.isFinite(Date.parse(value.confirmedAt))
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const collection = '/api/v1/memories'
export function parseMemory(method: string | undefined, url: URL, body?: unknown): MemoryRequest | undefined {
  if (method === 'GET' && url.pathname === collection) {
    const query = url.searchParams
    for (const [key,value] of query) {
      if (!['pageNum','pageSize','kindCode'].includes(key) || query.getAll(key).length !== 1 ||
          !/^[1-9][0-9]{0,9}$/.test(value)) return
    }
    const pageNum = Number(query.get('pageNum') ?? '1')
    const pageSize = Number(query.get('pageSize') ?? '20')
    const kindCode = query.has('kindCode') ? Number(query.get('kindCode')) : undefined
    if (!positive(pageNum) || pageSize>100 || (kindCode!==undefined &&
       kindCode!==MemoryKind.Personal && kindCode!==MemoryKind.Image)) return
    return {action:'list',page:{pageNum,pageSize,kindCode}}
  }
  if (url.search) return
  if (method === 'POST' && url.pathname === collection && fields(body,['text','sessionId','eventId'])) {
    const {text,sessionId,eventId} = body
    if (typeof text === 'string' && text.trim() && Array.from(text).length <= 2000 && !text.includes('\0') &&
        typeof sessionId === 'string' && uuid.test(sessionId) && typeof eventId === 'string' && uuid.test(eventId)) {
      return {action:'add',input:{text,sessionId,eventId}}
    }
    return
  }
  const id = /^\/api\/v1\/memories\/(\d+)$/.exec(url.pathname)?.[1]
  if (!memoryId(id)) return
  if (method === 'GET') return {action:'detail',memoryId:id}
  if (!record(body) || !positive(body.versionNo)) return
  const ref = {memoryId:id,versionNo:body.versionNo}
  if (method === 'DELETE' && fields(body,['versionNo'])) return {...ref,action:'remove'}
  if (method !== 'PATCH') return
  if (fields(body,['versionNo','ruleText']) && typeof body.ruleText==='string' && body.ruleText.trim()
      && body.ruleText.length <= 120 && !body.ruleText.includes('\0')) return {...ref,action:'edit',ruleText:body.ruleText}
  if (fields(body,['versionNo','statusCode']) &&
     (body.statusCode===MemoryStatus.Active || body.statusCode===MemoryStatus.Disabled)) {
    return {...ref,action:'status',statusCode:body.statusCode}
  }
}
