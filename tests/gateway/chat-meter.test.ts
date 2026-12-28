import assert from 'node:assert/strict'
import test from 'node:test'
import { meterFlash, flashRate } from '../../apps/gateway/chat-meter.ts'

const at=(stamp:string)=>Date.parse(stamp+'+08:00')
const off=at('2026-12-29T02:00:00')
const peak=at('2026-12-29T10:00:00')
const valid={prompt_tokens:1000,completion_tokens:200,prompt_cache_hit_tokens:768,prompt_cache_miss_tokens:232}
const usage=(values:object={},clock=off)=>meterFlash({id:'request_9',usage:{...valid,...values}},clock,'mock-only')

test('北京时间高峰前闭后开，节假日和周末空闲，未维护的工作日日历不擅自估价',()=>{
  for(const hour of ['08:59:59','12:00:00','13:59:59','18:00:00','23:59:59'])
    assert.equal(flashRate(at('2026-12-29T'+hour)),10)
  for(const hour of ['09:00:00','11:59:59','14:00:00','17:59:59'])
    assert.equal(flashRate(at('2026-12-29T'+hour)),20)
  for(const date of ['2026-10-01','2026-12-27','2027-01-01','2027-02-10','2027-04-05','2027-05-05','2027-06-09',
    '2027-09-15','2027-10-05','2027-10-09']) assert.equal(flashRate(at(date+'T10:00:00')),10,date)
  assert.equal(flashRate(at('2027-02-15T10:00:00')),20)
  assert.equal(flashRate(at('2028-01-04T10:00:00')),undefined)
  assert.equal(flashRate(NaN),undefined)
})
test('按缓存、未命中和输出用量逐项精确估算，服务商正文和自报费用不得入账',()=>{
  const info=usage({cost:99,prompt_tokens_details:{cached_tokens:768},total_tokens:1200})
  assert.deepEqual(info,{inputTokens:1000,outputTokens:200,meter:{providerRequestId:'request_9',hit:768,miss:232,
    priceVersion:10,estimatedCost:'0.0010473600'}})
  assert.equal(usage({},peak).meter?.estimatedCost,'0.0020947200')
  assert.equal(usage({prompt_tokens:1,prompt_cache_hit_tokens:1,prompt_cache_miss_tokens:0,completion_tokens:0})
    .meter?.estimatedCost,'0.0000000200')
  assert.equal(usage({prompt_tokens:0,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:0,completion_tokens:0})
    .meter?.estimatedCost,'0.0000000000')
  assert.equal(usage({prompt_tokens:2147483647,prompt_cache_miss_tokens:2147483647,prompt_cache_hit_tokens:0,
    completion_tokens:2147483647},peak).meter?.estimatedCost,'21474.8364700000')
})
test('缓存不全或明细矛盾保留原始可用计数，未知不写零，异常标识不入账',()=>{
  for(const data of [{prompt_cache_hit_tokens:-1},{prompt_cache_hit_tokens:'768'},{prompt_cache_miss_tokens:undefined},
    {prompt_cache_hit_tokens:767},{total_tokens:300},{prompt_tokens_details:{cached_tokens:3}},{completion_tokens:0.1},
    {prompt_tokens:2147483648}]) assert.equal(usage(data).meter?.estimatedCost,undefined)
  assert.equal(usage({completion_tokens:null}).outputTokens,null)
  assert.deepEqual(usage({prompt_cache_miss_tokens:232.3}).meter,{providerRequestId:'request_9'})
  assert.deepEqual(usage({},NaN).meter,{providerRequestId:'request_9',hit:768,miss:232})
  assert.deepEqual(meterFlash({usage:{prompt_tokens:17}},off,'test'),{inputTokens:17,outputTokens:null})
  for(const id of ['fake-key','xxfake-keyxx','x'.repeat(129),'a\nb',{},'sk-secret','']) {
    assert.equal(meterFlash({id,usage:valid},off,'fake-key').meter?.providerRequestId,undefined)
  }
})

test('普通聊天、协作、校验及回执失败逐步透传，角色结果不夹带服务商原回复',async()=>{
  const {completeChat}=await import('../../apps/gateway/deepseek-chat.ts')
  const {writeBrief}=await import('../../apps/gateway/team-brief.ts')
  const {checkBrief}=await import('../../apps/gateway/team-quality.ts')
  const {briefConstraints}=await import('../../apps/gateway/team-constraints.ts')
  const key='synthetic-only',signal=AbortSignal.timeout(3000)
  const send=(answer:unknown):typeof fetch=>async()=>Response.json({
    id:'usage_test',usage:valid,choices:[{message:{role:'assistant',content:JSON.stringify(answer)},finish_reason:'stop'}]})
  const question='为新月书社拟定计划'
  const options={key,signal,maxTokens:1024,requestTimeoutMs:1500,request:send({answer:'草稿'})}
  const results=[
    await completeChat(key,question,[],[],signal,send({action:'chat',answer:'答复'})),
    await writeBrief(options,26,question),
    await checkBrief({...options,request:send({decision:'pass',c1:'ok',answer:''})},question,briefConstraints(question),'草稿'),
    await writeBrief({...options,request:send({answer:3})},27,question),
    await checkBrief(options,question,briefConstraints(question),'草稿'),
  ]
  assert.deepEqual(results.map(row=>'failure' in row?row.failure:undefined),[undefined,undefined,undefined,'invalid_output','invalid_output'])
  for(const result of results) {
    assert.equal(result.meter?.hit,768)
    assert.equal(result.meter?.miss,232)
    assert.equal(result.meter?.providerRequestId,'usage_test')
    assert.ok(!('msg' in result) && !('choices' in result))
  }
})
