import assert from 'node:assert/strict'
import test from 'node:test'
import type { PoolClient } from 'pg'
import { agentTools, StaleToolReceipt } from '../../apps/gateway/agent-tools.ts'
import { taskPlanner } from '../../apps/gateway/task-planner.ts'
import { retryRead } from '../../apps/gateway/task-read.ts'
import { parseTask } from '../../apps/gateway/task-context.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
const text='甲17盒，乙29盒，生成表格'
const signal=new AbortController().signal
const fakeDb={} as PoolClient
const photos={
  async recentForChat():Promise<never> {throw Error('不应读取图片')},
  async statusForChat():Promise<never> {throw Error('不应读取图片')},
}
const make=(question=text,policy=structuredClone(defaultAgentPolicy))=>{
  const query=agentTools(photos,{employeeId:'101',version:1},
    {sessionKey:'private-session',eventKey:'private-event',refs:[],text:question},
    undefined,[],undefined,policy.maxSteps,policy.memoryEnabled,policy.tools.get_preference)
  const task=parseTask([question])!
  return taskPlanner(task,question,policy,query,'mock-key-no-network')
}
const call=(name:string,id='a',args={})=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
function response(message:object) {
  return Response.json({choices:[{message:{role:'assistant',...message},finish_reason:'tool_calls'}],
    usage:{prompt_tokens:11,completion_tokens:12}})
}

test('按回执调整下一轮工具，重复目标和编号均停止，断点不保留清单内容',async()=>{
  const agent=make()
  const first=await agent.decide(signal,async()=>response({tool_calls:[call('aggregate_data')]}))
  assert.deepEqual(first.calls,[{id:'a',name:'aggregate_data'}])
  await agent.execute(fakeDb,first.calls,signal,()=>{})
  assert.deepEqual(agent.pending(),['generate_table'])
  const saved=agent.checkpoint()
  assert.doesNotMatch(JSON.stringify(saved),/甲|乙|盒|private-session/u)
  const restored=make()
  await restored.restore(fakeDb,saved,2,signal)
  const decision=await restored.decide(signal,async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.equal(body.messages.at(-1).tool_call_id,'a')
    assert.match(body.messages.at(-1).content,/46/u)
    assert.ok(!body.tools.some((item:{function:{name:string}})=>item.function.name==='aggregate_data'))
    return response({tool_calls:[call('generate_table','b')]})
  })
  assert.equal(decision.calls?.[0].name,'generate_table')
  for(const action of [call('aggregate_data','c'),call('generate_table','a')])
    assert.equal((await restored.decide(signal,async()=>response({tool_calls:[action]}))).fault,'loop')
  const tampered=structuredClone(saved)
  Object.assign(tampered[0],{receipt:'invalid'})
  await assert.rejects(make().restore(fakeDb,tampered,2,signal),StaleToolReceipt)
})
test('拒绝伪造参数、图片调用和混批，重规划与模型纠错分别计数',async()=>{
  const planner=make()
  assert.equal((await planner.decide(signal,async()=>response({tool_calls:[call('aggregate_data','a',{x:1})]}))).fault,'invalid_arguments')
  assert.equal((await planner.decide(signal,async()=>response({tool_calls:[call('generate_image')]}))).fault,'forbidden')
  assert.equal((await planner.decide(signal,async()=>response({tool_calls:[
    call('aggregate_data'),call('list_personal_preferences','b',{topic:'order'})]}))).fault,'invalid_arguments')
  assert.equal(planner.adjust('invalid_arguments'),true)
  assert.equal(planner.adjust('loop'),true)
  assert.equal(planner.adjust('invalid_arguments'),false)
  assert.equal(planner.adjust('invalid_output'),true)
  assert.equal(planner.adjust('invalid_output'),false)
  assert.equal((await planner.decide(signal,async()=>new Response('',{status:503}))).failure,'unavailable')
})
test('单步预算隐藏偏好工具，关闭的工具不可构造调用，限制实际最大输出',async()=>{
  const policy=structuredClone(defaultAgentPolicy)
  policy.maxSteps=1
  policy.maxTokens=513
  policy.tools.get_task_context=false
  const planner=make(text,policy)
  const choice=await planner.decide(signal,async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.equal(body.max_tokens,513)
    assert.doesNotMatch(JSON.stringify(body.tools),/get_task_context|personal_preferences|_image/u)
    return response({tool_calls:[call('get_task_context')]})
  })
  assert.equal(choice.fault,'forbidden')
  policy.tools.generate_table=false
  assert.equal(make(text,policy).prepare()?.kind,'forbidden')
  policy.maxCorrections=0
  assert.equal(make(text,policy).adjust('invalid_output'),false)
})
test('只读瞬时错误有限重试，永久失败、授权拒绝和取消均不重试',async()=>{
  let count=0,attempt=0
  const retry=()=>{count++}
  const transient=Object.assign(Error(),{code:'EAGAIN'})
  assert.equal(await retryRead(async()=>{if(++attempt<3)throw transient;return 7},signal,2,retry),7)
  assert.equal(count,2)
  await assert.rejects(retryRead(async()=>{throw transient},signal,1,retry))
  assert.equal(count,3)
  for(const error of [Error(),Object.assign(Error(),{code:'EACCES'})])
    await assert.rejects(retryRead(async()=>{throw error},signal,2,retry))
  await assert.rejects(retryRead(async()=>{throw transient},AbortSignal.abort(),2,retry))
  assert.equal(count,3)
})
