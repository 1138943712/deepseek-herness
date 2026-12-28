import { fields } from './memory.ts'
import { isChatProgress, type ChatProgress } from './chat-progress.ts'

/** 持久化阶段及对外查询状态分开。所有工具调用均属于原消息，不允许按恢复票据创建新消息。 */
export const RunStage = {
  Ready:10, Sending:20, WaitingDelivery:30, Delivered:40, Cancelled:50,
  Unconfirmed:60, Expired:70, Invalidated:80,
} as const
export const runStageRegistry = {
  field:'app.agent_run.stage_code', codes:RunStage,
  labels:{10:'待执行',20:'已登记请求',30:'待交付',40:'已交付',50:'已取消',60:'待核实',70:'已过期',80:'已失效'},
  introducedIn:14, deprecatedIn:null, defaultValue:undefined, nullMeaning:undefined,
} as const
export const RecoveryStatus = { Working:10, Completed:20, Stopped:30 } as const
export interface RecoveryData {
  statusCode:10|20|30
  reply:string
  progress:ChatProgress[]
}
export function isRecoveryData(value:unknown):value is RecoveryData {
  return fields(value,['statusCode','reply','progress']) && typeof value.reply==='string'
    && value.reply.length<=65000 && Array.isArray(value.progress) && value.progress.length<=24
    && value.progress.every(isChatProgress)
    && (value.statusCode===RecoveryStatus.Working ? value.reply===''
      : (value.statusCode===RecoveryStatus.Completed || value.statusCode===RecoveryStatus.Stopped) && !!value.reply.trim())
}
export function isAgentMarker(value:unknown):value is {marker:string} {
  return fields(value,['marker']) && typeof value.marker==='string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value.marker)
}
export function isAgentSource(value:unknown):value is {sessionId:string;eventId:string;text:string} {
  return fields(value,['sessionId','eventId','text']) && typeof value.text==='string'
    && !!value.text.trim() && Array.from(value.text).length<=2000
    && [value.sessionId,value.eventId].every(k=>typeof k==='string' && !!k && k.length<=256 && !/\p{Cc}/u.test(k))
}
