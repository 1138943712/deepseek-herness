/** 仅由隔离演练显式启用。真实计时，模型与工具列表使用合成响应。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { chatService, registerUsage, unavailable } from '../../apps/gateway/chat-service.ts'
import { chatTemplateVersion } from '../../apps/gateway/deepseek-chat.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import type { Binding, Store } from '../../apps/gateway/store.ts'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'

const { Registered, Completed, Unconfirmed } = ChatStatus

async function setup(store: Store, binding: Binding, continuation: boolean) {
  const sessionKey = digest('timeout')
  const eventKey = digest('timeout','model')
  const orphan = digest('timeout','orphan')
  const turn = {binding,sessionKey,eventKey,text:'最新一张图的进度如何？',refs:[],omitHistory:true}
  await store.transaction(binding,async db=>{
    const memory = memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    assert.ok(await memory.claim({sessionKey,eventKey:orphan}))
    assert.ok(await registerUsage(db,binding.employeeId,orphan,chatTemplateVersion))
  })
  const images = imageApi(store,()=>assert.fail('超时演练不能生图'))
  let calls = 0
  const provider: typeof fetch = async (_,init)=>{
    calls++
    const signal = init?.signal
    assert.ok(signal)
    if (continuation && calls===1) {
      await wait(9000,undefined,{signal})
      const item = {id:'check',type:'function',function:{name:'list_recent_images',arguments:'{}'}}
      const message = {role:'assistant',content:null,tool_calls:[item]}
      return Response.json({choices:[{message,finish_reason:'tool_calls'}]})
    }
    await wait(65000,undefined,{signal})
    throw Error('请求未如期取消')
  }
  const chat = chatService(store,'synthetic-key',{
    ...images, recentForChat:async()=>[{taskId:'1',simulated:true,failed:false,status:'模拟生图 · 处理中'}],
  },provider)
  async function check(key: string, expected: number[]) {
    const result = await store.transaction(binding,db=>db.query(
      'SELECT status_code FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no',
      [binding.employeeId,key]))
    assert.deepEqual(result.rows.map(r=>r.status_code),expected)
  }
  async function timed() {
    const begin = performance.now()
    const signal = new AbortController().signal
    await assert.rejects(chat.respond(turn,signal),continuation ? {name:'TimeoutError'} : {message:unavailable})
    const elapsed = Math.round(performance.now()-begin)
    const limit = continuation ? 50000 : 45000
    assert.ok(elapsed>=limit-250 && elapsed<limit+3500,'请求超时边界异常')
    assert.match(await chat.respond(turn,signal),/不会重复提交/u)
    assert.equal(calls,continuation ? 2 : 1)
    await check(eventKey,continuation ? [Completed,Unconfirmed] : [Unconfirmed])
    console.info('PASS 模拟请求超时，耗时毫秒',elapsed,'请求次数',calls,'重放零新增')
  }
  async function verify(status: number) {
    await check(orphan,[status])
    await check(eventKey,continuation ? [Completed,Unconfirmed] : [Unconfirmed])
    assert.equal(calls,continuation ? 2 : 1)
  }
  return {timed,verify,sweep:chat.sweep}
}

export async function chatDeadlines(a:Store, first:Binding, b:Store, second:Binding) {
  const one = await setup(a,first,false)
  const two = await setup(b,second,true)
  const start = performance.now()
  await Promise.all([one.timed(),two.timed()])
  await wait(Math.max(0,285000-(performance.now()-start)))
  await Promise.all([one.sweep(),two.sweep()])
  await Promise.all([one.verify(Registered),two.verify(Registered)])
  console.info('PASS 4 分 45 秒时双账号孤立登记均未提前结转')
  await wait(Math.max(0,303000-(performance.now()-start)))
  await one.sweep()
  await Promise.all([one.verify(Unconfirmed),two.verify(Registered)])
  await two.sweep()
  await Promise.all([one.verify(Unconfirmed),two.verify(Unconfirmed)])
  console.info('PASS 超过 5 分钟后各自仅结转本人登记，原有用量不变，全程无补发')
}
