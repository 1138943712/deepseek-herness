import type { PoolClient } from 'pg'
import { MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { checkOrder } from './answer-order.ts'
import { fields, type Memory, type Reference } from '../../packages/contracts/memory.ts'
import { digest } from './memory-store.ts'
import { chatTemplateVersion } from './deepseek-chat.ts'
import { imageQueries, maxChatSteps, type ImageReader, type ToolCall, type ToolMessage, type ToolRequest } from './chat-tools.ts'
import { preferenceQueries, preferenceReader, type PreferenceTurn } from './preference-tools.ts'
import type { Binding } from './store.ts'

export class StaleToolReceipt extends Error {}
interface Batch { calls:ToolCall[]; receipt:string }
export interface AgentCheckpoint { turnKey:string; batches:Batch[] }
interface Turn extends PreferenceTurn {refs:Reference[];taskData?:string}

/** 每个回合独享工具权限、批次和序号。恢复时重新读取原员工记录，逐步核实后再解锁下一步。 */
export function agentTools(images:ImageReader<PoolClient>,binding:Binding,turn:Turn,focusKey?:string,known:readonly Memory[]=[],available?:readonly number[],limit=maxChatSteps,memoryEnabled=true,allowDetail=true) {
  const image=imageQueries(images,binding,turn.sessionKey,turn.text,focusKey)
  const preferences=preferenceQueries(turn,known,available,allowDetail)
  const memoryAccess=()=>focusKey||!memoryEnabled?undefined:preferences.access()
  const access=()=>memoryAccess()?[]:image.access()
  const {category,platform,shop,purpose,product}=turn.scope ?? {}
  const turnKey=digest('agent',binding.employeeId,String(binding.version),turn.sessionKey,turn.eventKey,turn.text,
    JSON.stringify([focusKey,category,platform,shop,purpose,product,turn.refs.map(ref=>[ref.memoryId,ref.versionNo])]))
  const batches:Batch[]=[]
  let ended=false

  async function read(db:PoolClient,calls:unknown,signal:AbortSignal) {
    if (ended || batches.length>=limit-1) throw Error('已结束本轮查询')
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
      || !Array.isArray(saved.batches) || !saved.batches.length || saved.batches.length>=limit) throw new StaleToolReceipt(invalid)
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
  function used(indexes:readonly number[]=[],matched:readonly number[]=[]):Reference[] {
    if(ended || memoryAccess()?.inquiry) return []
    const refs=preferences.refs()
    const supplied=memoryAccess()?.supplied??[]
    if(new Set(indexes).size!==indexes.length || indexes.some(n=>!supplied.includes(n) || !refs[n-1])
       || new Set(matched).size!==matched.length || matched.some(n=>!Number.isInteger(n) || !known[n-1]))
      throw Error('使用了本轮未核实的偏好')
    return [...indexes.map(n=>refs[n-1]),...matched.map(n=>known[n-1])]
      .map(({memoryId,versionNo})=>({memoryId,versionNo}))
  }
  function orderHint() {
    const access=memoryAccess()
    if(!access || access.inquiry) return
    const order=[...known,...access.supplied.map(i=>preferences.ruleAt(i))].find(row=>row?.topicCode===MemoryTopic.Order)
    if(order?.ruleText.startsWith('清单先给汇总')) return 'summary' as const
    if(order?.ruleText.startsWith('清单先列明细')) return 'details' as const
  }
  function prepareAnswer(answer:string,indexes:readonly number[]=[],matched:readonly number[]=[]) {
    const refs=used(indexes,matched)
    if(!refs.length) return {answer,used:refs}
    const order=[...indexes.map(i=>preferences.ruleAt(i)),...matched.map(i=>known[i-1])]
      .find(row=>row?.topicCode===MemoryTopic.Order)
    if(!order) return {answer,used:refs}
    const result=checkOrder(turn.text,answer,order.ruleText,turn.taskData)
    return {answer:result.answer,used:result.used?refs:refs.filter(ref=>ref.memoryId!==order.memoryId)}
  }
  async function adopt(db:PoolClient,indexes:readonly number[]=[],matched:readonly number[]=[]) {
    const store=preferenceReader(db,binding.employeeId)
    for(const ref of used(indexes,matched)) await store.adopt(turn,ref,chatTemplateVersion)
  }
  function taskOrder() {
    const hint=orderHint()
    const access=memoryAccess()
    if(!hint || !access) return []
    const rule=[...known,...access.supplied.map(i=>preferences.ruleAt(i))].find(row=>row?.topicCode===MemoryTopic.Order)
    return rule?[{memoryId:rule.memoryId,versionNo:rule.versionNo}]:[]
  }
  return {access,memoryAccess,taskOrder,run,checkpoint,restore,adopt,prepareAnswer,orderHint,report:image.report,focus:image.focus}
}
