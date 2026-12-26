import { fields } from './memory.ts'

/** 私有对话流只传已执行的查询。10 为列表，20 为本轮序号对应的详情。 */
export const ChatStep = { List: 10, Detail: 20 } as const
export type ChatProgress =
  | { kindCode: typeof ChatStep.List; count: number }
  | { kindCode: typeof ChatStep.Detail; index: 1 | 2; found: boolean }
export interface ChatReply { reply: string; local: boolean }

export function isChatProgress(event: unknown): event is ChatProgress {
  if (fields(event,['kindCode','count']) && event.kindCode === ChatStep.List) {
    return event.count === 0 || event.count === 1 || event.count === 2
  }
  return fields(event,['kindCode','index','found']) && event.kindCode === ChatStep.Detail
    && (event.index === 1 || event.index === 2) && typeof event.found === 'boolean'
}

/** /api/v1/chat 的 JSON 答复和 SSE 的每个 data 帧共用同一结构。 */
export function chatData(value: unknown): ChatProgress | ChatReply {
  if (fields(value,['code','data','message']) && value.code === 200
    && typeof value.message === 'string' && value.message.trim()) {
    const {data} = value
    if (isChatProgress(data)) return data
    if (fields(data,['reply','local']) && typeof data.reply === 'string' && typeof data.local === 'boolean') {
      return {reply:data.reply,local:data.local}
    }
  }
  throw Error('无法核实本轮对话结果')
}
