import type { PoolClient } from 'pg'
import { fields, type Memory, type Reference } from '../../packages/contracts/memory.ts'
import { digest } from './memory-store.ts'
import { chatTemplateVersion } from './deepseek-chat.ts'
import { imageQueries, maxChatSteps, type ImageReader, type ToolCall, type ToolMessage, type ToolRequest } from './chat-tools.ts'
import { preferenceQueries, preferenceReader, type PreferenceTurn } from './preference-tools.ts'
import type { Binding } from './store.ts'

export class StaleToolReceipt extends Error {}
interface Batch { calls:ToolCall[]; receipt:string }
export interface AgentCheckpoint { turnKey:string; batches:Batch[] }
interface Turn extends PreferenceTurn {refs:Reference[]}

/** 每个回合独享工具权限、批次和序号。恢复时重新读取原员工记录，逐步核实后再解锁下一步。 */
export function agentTools(images:ImageReader<PoolClient>,binding:Binding,turn:Turn,focusKey?:string,known:readonly Memory[]=[]) {
  const image=imageQueries(images,binding,turn.sessionKey,turn.text,focusKey)
  const preferences=preferenceQueries(turn,known)
  const memoryAccess=()=>focusKey?undefined:preferences.access()
  const access=()=>memoryAccess()?[]:image.access()
  const {category,platform,shop,purpose,product}=turn.scope ?? {}
  const turnKey=digest('agent',binding.employeeId,String(binding.version),turn.sessionKey,turn.eventKey,turn.text,
    JSON.stringify([focusKey,category,platform,shop,purpose,product,turn.refs.map(ref=>[ref.memoryId,ref.versionNo])]))
  const batches:Batch[]=[]
  let ended=false

  async function read(db:PoolClient,calls:unknown,signal:AbortSignal) {
    if (ended || batches.length>=maxChatSteps-1) throw Error('已结束本轮查询')
    signal.throwIfAborted()
    const step=memoryAccess()
      ? await preferences.run(preferenceReader(db,binding.employeeId),calls,signal)
      : await image.run(db,{content:null,calls},signal)
    // 不将对话、工具回执、偏好正文或原始任务编号复制到断点。
    const receipt=digest(turnKey,JSON.stringify([step.messages,preferences.refs(),image.taskKeys()]))
    batches.push({calls:step.calls,receipt})
    ended=!!step.done
    return step
  }
  async function run(db:PoolClient,request:ToolRequest,signal:AbortSignal) {
    return read(db,request.calls,signal)
  }
  function checkpoint():AgentCheckpoint|undefined {
    if (batches.length && !ended) return {turnKey,batches:structuredClone(batches)}
  }
  async function restore(db:PoolClient,saved:unknown,signal:AbortSignal) {
    const invalid='原查询已变化，不能继续旧任务'
    const messages:ToolMessage[]=[]
    if (batches.length || !fields(saved,['turnKey','batches']) || saved.turnKey!==turnKey
      || !Array.isArray(saved.batches) || !saved.batches.length || saved.batches.length>=maxChatSteps) throw new StaleToolReceipt(invalid)
    try {
      for (const batch of saved.batches) {
        if (!fields(batch,['calls','receipt']) || typeof batch.receipt!=='string' || !/^[a-f0-9]{64}$/u.test(batch.receipt)) throw new StaleToolReceipt(invalid)
        const step=await read(db,batch.calls,signal)
        if (ended || batches.at(-1)?.receipt!==batch.receipt) throw new StaleToolReceipt(invalid)
        messages.push(...step.messages)
      }
      return messages
    } catch (error) {
      // 中途核对失败的本轮序号不可再次使用，必须重新创建回合。
      ended=true
      throw error
    }
  }
  async function adopt(db:PoolClient,indexes:readonly number[]=[]) {
    if (!ended && memoryAccess()) await preferences.adopt(preferenceReader(db,binding.employeeId),indexes,chatTemplateVersion)
  }
  return {access,memoryAccess,run,checkpoint,restore,adopt,report:image.report,focus:image.focus}
}
