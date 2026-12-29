import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Send,fanOut } from '../../apps/gateway/send.ts'

const items=[1,2,3,4,5].map(n=>new Send(String(n),n))

test('Send 仅保留指定并发，分支提前失败后继续补位，返回值按原顺序',async()=>{
  const gate=Promise.withResolvers<void>()
  const calls:number[]=[]
  let busy=0,peak=0
  const results=await fanOut(items,{concurrency:2},async n=>{
    calls.push(n)
    peak=Math.max(++busy,peak)
    try {
      if(n===1) await gate.promise
      if(n===2) throw Error('分支失败')
      if(n===5) gate.resolve()
      return 2*n
    } finally { busy-- }
  })
  assert.equal(peak,2)
  assert.equal(busy,0)
  assert.deepEqual(calls,[1,2,3,4,5])
  assert.deepEqual(results.map(r=>r.status==='fulfilled'?r.value:r.reason.message),[2,'分支失败',6,8,10])
})
test('Send 取消后不领取新任务，已执行的仍收回结果',async()=>{
  const controller=new AbortController()
  const calls:number[]=[]
  const results=await fanOut(items,{concurrency:2,signal:controller.signal},async n=>{
    calls.push(n)
    if(n===2) controller.abort()
    return n
  })
  assert.deepEqual(calls,[1,2])
  assert.deepEqual(results.map(r=>r.status),['fulfilled','fulfilled','rejected','rejected','rejected'])
  for(const result of results.slice(2)) {
    assert.equal(result.status,'rejected')
    assert.equal(result.reason,controller.signal.reason)
  }
})
test('Send 参数与分支键在执行前整批校验',async()=>{
  let calls=0
  const run=async()=>++calls
  for(const concurrency of [0,1.1,NaN,Infinity,6]) await assert.rejects(fanOut(items,{concurrency},run),RangeError)
  for(const key of [' ','2']) await assert.rejects(fanOut([...items,new Send(key,6)],{concurrency:2},run),/分支标识/)
  assert.deepEqual(await fanOut([],{concurrency:1},run),[])
  assert.equal(calls,0)
})
