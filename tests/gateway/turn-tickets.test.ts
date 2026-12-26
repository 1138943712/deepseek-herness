import assert from 'node:assert/strict'
import test from 'node:test'
import { getEventListeners } from 'node:events'
import { turnTickets } from '../../apps/gateway/turn-tickets.ts'

test('上下文读取与登记顺序任意，同一标识只执行一次并交付一次',async()=>{
  for (const early of [true,false]) {
    const tickets = turnTickets<string>()
    const {signal} = new AbortController()
    let runs=0
    const register = () => tickets.register('one',async()=>{ runs++; return '本人消息' })
    const take = () => tickets.take('one',signal,1000)
    if (!early) await register()
    const answer = take()
    await assert.rejects(take(),/失效/u)
    if (early) await register()
    assert.equal(await answer,'本人消息')
    await assert.rejects(register(),/已登记/u)
    await assert.rejects(take(),/失效/u)
    assert.equal(runs,1)
    assert.equal(getEventListeners(signal,'abort').length,0)
  }
})

test('并发登记不能覆盖最先取得登记权的消息，失败时即时通知等待者',async()=>{
  const tickets = turnTickets<string>()
  const {signal} = new AbortController()
  const ready = Promise.withResolvers<string>()
  const first = tickets.register('one',()=>ready.promise)
  const result = tickets.take('one',signal,1000)
  await assert.rejects(tickets.register('one',async()=>'另一条'),/已登记/u)
  ready.resolve('第一条')
  await first
  assert.equal(await result,'第一条')
  const waiting = assert.rejects(tickets.take('bad',signal,10000),/失效/u)
  await assert.rejects(tickets.register('bad',async()=>{throw Error('登记中断')}),/登记中断/u)
  await waiting
  await assert.rejects(tickets.take('bad',signal,1000),/失效/u)
})

test('取消或等待超时后不保留迟到的消息，注销监听器，过期占位可释放',async()=>{
  let now=10
  const tickets = turnTickets<string>(()=>now,2)
  const client = new AbortController()
  const signal = new AbortController().signal
  const pending = tickets.take('cancel',client.signal,10000)
  client.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await assert.rejects(tickets.take('lost',signal,5),/失效/u)
  assert.equal(getEventListeners(signal,'abort').length,0)
  for (const marker of ['cancel','lost']) {
    await tickets.register(marker,async()=>'迟到消息')
    await assert.rejects(tickets.take(marker,signal,1000),/失效/u)
  }
  await assert.rejects(tickets.register('next',async()=>'满'),/过多/u)
  now += 60000
  await tickets.register('next',async()=>'正常')
  assert.equal(await tickets.take('next',signal,1000),'正常')
  await tickets.register('old',async()=>'未领取')
  now += 60000
  await assert.rejects(tickets.take('old',signal,1000),/失效/u)
})
