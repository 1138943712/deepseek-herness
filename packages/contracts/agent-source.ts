import { fields } from './memory.ts'
import { isAgentMarker, isRecoveryData, RecoveryStatus, type RecoveryData } from './agent-recovery.ts'

/** 只用于当前工作区的只读定位。浏览器永远不接收或提交内部 marker。 */
export interface DetachedTurn {
  marker: string
  eventId: string
  turn: number
}
export interface VerifiedTurn extends DetachedTurn {
  inputHash: string
  saved?: RecoveryData
}

export const agentReceiptsPath = '/api/v1/agent-receipts'
export const detachedPath = '/api/v1/agent/detached'
export const sourcePath = '/api/v1/agent/source'

export function sourceIdentifier(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 256 && !/\p{Cc}/u.test(value)
}

export function isDetachedTurn(value: unknown): value is DetachedTurn {
  return fields(value, ['marker', 'eventId', 'turn']) && isAgentMarker({marker:value.marker})
    && sourceIdentifier(value.eventId) && typeof value.turn === 'number'
    && Number.isSafeInteger(value.turn) && value.turn >= 1
}

export function isVerifiedTurn(value: unknown): value is VerifiedTurn {
  if (!fields(value, ['marker','eventId','turn','inputHash']) &&
    !(fields(value,['marker','eventId','turn','inputHash','saved']) &&
      isRecoveryData(value.saved) && value.saved.statusCode===RecoveryStatus.Completed)) return false
  const {marker,eventId,turn,inputHash}=value
  return isDetachedTurn({marker,eventId,turn}) && typeof inputHash==='string' && /^[a-f0-9]{64}$/.test(inputHash)
}

/** 只接受已通过会话和员工校验的展示字段。该函数也会被嵌入企业工作台。 */
export interface InlineReceipt {
  eventId: string
  turn: number
  waiting: boolean
  text: string
}

export function isInlineReceipt(value: unknown): value is InlineReceipt {
  return typeof value === 'object' && value !== null && Object.keys(value).length === 4
    && 'eventId' in value && typeof value.eventId === 'string' && value.eventId.length > 0 && value.eventId.length <= 256
    && 'turn' in value && typeof value.turn === 'number' && Number.isSafeInteger(value.turn) && value.turn > 0
    && 'waiting' in value && typeof value.waiting === 'boolean'
    && 'text' in value && typeof value.text === 'string' && !!value.text.trim() && value.text.length <= 70000
}
