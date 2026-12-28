import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { isRecoveryData, RecoveryStatus, type RecoveryData } from '../../packages/contracts/agent-recovery.ts'
import { isVerifiedTurn, sourceIdentifier, type VerifiedTurn } from '../../packages/contracts/agent-source.ts'
import { fields } from '../../packages/contracts/memory.ts'

/** 宿主 v4 要求 assistant/message 位于打开的步骤内。已结束的轮次由工作区会话伴随存储补交。 */
export interface HistoryKey extends Omit<VerifiedTurn,'saved'> {
  sessionId:string
  seq:number
}
interface Stored extends HistoryKey { envelope:string }
interface Table {
  entries():Iterable<[string,Stored]>
  get(key:string):Stored|undefined
  put(key:string,value:Stored):Promise<void>
  delete(key:string):Promise<boolean>
}
export interface StorageDomain {
  open(spec:unknown):Promise<{table(name:string):Table;close():Promise<void>}>
}
export interface History {
  entries(sessionId:string):Iterable<HistoryKey>
  read(key:HistoryKey):RecoveryData|undefined
  put(key:HistoryKey,data:RecoveryData):Promise<void>
  forget(key:HistoryKey):Promise<void>
}

export function sourceHash(...parts:string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
function valid(value:unknown):value is Stored {
  if(!fields(value,['sessionId','seq','turn','marker','eventId','inputHash','envelope'])) return false
  const {sessionId,seq,turn,marker,eventId,inputHash,envelope}=value
  return sourceIdentifier(sessionId) && typeof seq==='number' && Number.isSafeInteger(seq) && seq>=0
    && isVerifiedTurn({turn,marker,eventId,inputHash}) && typeof envelope==='string'
    && envelope.length<=600000 && /^[A-Za-z0-9_-]{40,}$/.test(envelope)
}
const recordId=(key:HistoryKey)=>sourceHash(key.sessionId,key.eventId)
function associated(key:HistoryKey) {
  return Buffer.from(JSON.stringify([key.sessionId,key.eventId,key.seq,key.turn,key.marker,key.inputHash]))
}

/** 一条原始消息至多一个结果。只保存会话坐标和经实例密钥保护的最终答复，不保存原始问题。 */
export function historyTable(table:Table,token:string):History {
  const secret=Buffer.from(hkdfSync('sha256',token,'dsh-workspace','agent-history-v1',32))
  function find(key:HistoryKey) {
    const item=table.get(recordId(key))
    if(item && (!valid(item) || !associated(item).equals(associated(key)))) throw Error('历史坐标不匹配')
    return item
  }
  function read(key:HistoryKey) {
    const item=find(key)
    if(!item) return
    const buf=Buffer.from(item.envelope,'base64url')
    const decipher=createDecipheriv('aes-256-gcm',secret,buf.subarray(0,12))
    decipher.setAAD(associated(key))
    decipher.setAuthTag(buf.subarray(-16))
    const data:unknown=JSON.parse(Buffer.concat([decipher.update(buf.subarray(12,-16)),decipher.final()]).toString())
    if(!isRecoveryData(data)||data.statusCode!==RecoveryStatus.Completed) throw Error('历史回执无效')
    return data
  }
  return {
    *entries(sessionId) {
      for(const [id,item] of table.entries()) {
        if(item.sessionId!==sessionId || id!==recordId(item)) continue
        const {envelope:_,...key}=item
        yield key
      }
    },
    read,
    async put(key,data) {
      if(!isRecoveryData(data)||data.statusCode!==RecoveryStatus.Completed) throw Error('未核实最终回执')
      const existing=read(key)
      if(existing) {
        if(existing.reply!==data.reply) throw Error('原消息已有不同答复')
        return
      }
      const iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',secret,iv)
      cipher.setAAD(associated(key))
      const envelope=Buffer.concat([iv,cipher.update(JSON.stringify(data),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url')
      const item={...key,envelope}
      if(!valid(item)) throw Error('恢复结果无效')
      await table.put(recordId(key),item)
      if(read(key)?.reply!==data.reply) throw Error('历史写入未确认')
    },
    async forget(key) {
      if(find(key)) await table.delete(recordId(key))
    },
  }
}

/** 使用工作区镜像已有的官方领域服务。领域键和版本固定，只有持久写入返回成功后才允许确认交付。 */
export async function openHistory(storage:StorageDomain,token:string) {
  const root='/opt/dsh/packages/storage/storage-domain/'
  const {defineDomain,domainTable}=await import(root+'lib/index.js')
  const {z}=createRequire(root+'package.json')('zod')
  const domain=await storage.open(defineDomain({
    name:'enterprise_agent_history',version:1,layout:'per-record',
    tables:{answers:domainTable(z.custom(valid))},
  }))
  return {...historyTable(domain.table('answers'),token),close:()=>domain.close()}
}
