import { setTimeout as sleep } from 'node:timers/promises'
import { isRecoveryData, RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'
import { fields } from '../../packages/contracts/memory.ts'
import { interruptedChat, progressText, type ChatProgress, type ChatReply } from '../../packages/contracts/chat-progress.ts'
import { gateway } from '../../plugins/harness/gateway.ts'
import { pausedChat,pauseRequested } from '../../packages/contracts/run-control.ts'

type Resolve = (marker:string, signal:AbortSignal, progress?:(event:ChatProgress)=>void) => Promise<ChatReply>

/** 私有流异常后只读原任务。保持同一条宿主回复，已显示的进度不得再输出一次。 */
export function reconnectChat(resolve:Resolve, send = gateway, pause = async (ms:number, signal:AbortSignal) => {
  await sleep(ms, undefined, {signal})
}, waitMs=30_000): Resolve {
  return async (marker, signal, progress) => {
    const emitted:string[] = []
    function notify(item: ChatProgress) {
      signal.throwIfAborted()
      progress?.(item)
      emitted.push(progressText(item))
    }
    try {
      return await resolve(marker, signal, notify)
    } catch {
      signal.throwIfAborted()
    }
    // 活动流只短暂等待。工作区重启或长时间断线由原会话面板取回，绝不重新兑换 /chat。
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(waitMs)])
    for (let attempt = 0; attempt < 20; attempt++) {
      await pause(Math.min(200 * (attempt + 1), 1600), deadline)
      deadline.throwIfAborted()
      const result = await send('/api/v1/agent/recover', {marker}, deadline).catch(()=>undefined)
      deadline.throwIfAborted()
      if (!result || result.status === 503) continue
      if (result.status !== 200) break
      const body:unknown = JSON.parse(result.body)
      if (!fields(body,['code','data','message']) || body.code !== 200 || typeof body.message !== 'string'
        || !body.message.trim() || !isRecoveryData(body.data)) break
      const {progress:events, reply, statusCode} = body.data
      if(statusCode===RecoveryStatus.Working && pauseRequested(events)) return {reply:pausedChat,local:false}
      if (emitted.some((name,i) => !events[i] || progressText(events[i]) !== name)) {
        // 失效结果可能只返回停止原因，不能借此替换已有进度或重用旧回答。
        if (statusCode === RecoveryStatus.Stopped) return {reply, local:false}
        if (statusCode === RecoveryStatus.Working && events.length < emitted.length) continue
        break
      }
      for (const event of events.slice(emitted.length)) notify(event)
      if (statusCode !== RecoveryStatus.Working) return {reply, local:false}
    }
    throw Error(interruptedChat)
  }
}
