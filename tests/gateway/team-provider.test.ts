import assert from 'node:assert/strict'
import test from 'node:test'
import { teamStep, type TeamModelOptions } from '../../apps/gateway/team-model.ts'
import { modelStep } from '../../apps/gateway/deepseek-chat.ts'
import { endpoint } from '../../apps/gateway/deepseek.ts'
import { providerDelay } from '../../apps/gateway/team-provider.ts'

const error={type:'internal_error',message:'临时失败，原始信息不得透传'}
const key='synthetic-provider-key'
const rejected={inputTokens:null,outputTokens:null,failure:'unavailable'}
const json={'content-type':'application/json'}

async function attempt(response:Response,settings:Partial<Pick<TeamModelOptions,'signal'|'requestTimeoutMs'>>={}) {
  let calls=0
  const request:typeof fetch=async(url,init)=>{
    calls++
    assert.equal(url,endpoint)
    assert.equal(init?.redirect,'error')
    return response
  }
  const result=await teamStep({key,request,signal:new AbortController().signal,requestTimeoutMs:3000,maxTokens:512,
    ...settings},'规划','{}')
  assert.equal(calls,1)
  assert.equal(response.body?.locked??false,false)
  return result
}

test('协作服务只标记已确认的临时拒绝，不自行重发或泄露供应商错误原文',async()=>{
  assert.deepEqual(await attempt(Response.json({error},{status:500})),{...rejected,retryAfterMs:1000})
})

for(const [status,details] of [
  [500,{type:'server_error',code:'server_error'}],
  [500,{type:'internal_error',param:null,code:null}],
  [429,{type:'rate_limit_error',code:'rate_limit_exceeded'}],
  [503,{type:'server_overloaded'}],
  [503,{code:'service_unavailable'}],
] as const) test('等待提示随明确拒绝传回 '+status+' '+JSON.stringify(details),async()=>{
  const response=Response.json({error:{...details,message:'模拟: "foo:bar"'}},{status,
    headers:{'retry-after':'3','content-type':'application/json; charset=UTF-8'}})
  assert.deepEqual(await attempt(response),{...rejected,retryAfterMs:3000})
})

test('单个 HTTP 日期和秒数受等待界限约束，非法、合并及过长值均不提前重试',()=>{
  const now=Date.UTC(2026,11,1,10)
  const date=(seconds:number)=>new Date(now+seconds*1000).toUTCString()
  for(const [raw,expected] of [[null,1000],['0',1000],['30',30000],[date(-4),1000],[date(5),5000]] as const)
    assert.equal(providerDelay(raw,now),expected)
  for(const raw of ['','-1','1.5','2s','2, 3','31','1e1','2026-01-10',date(31),date(5)+', '+date(6)])
    assert.equal(providerDelay(raw,now),undefined)
})

for(const status of [400,401,402,403,408,422,429,502,503,504]) test('状态与临时码不匹配 '+status,async()=>{
  assert.deepEqual(await attempt(Response.json({error},{status})),rejected)
})

for(const [label,body] of [
  ['用量',{error,usage:{prompt_tokens:1}}],['成功回执',{error,choices:[]}],
  ['错误与成功标识共存',{error,success:true}],['冲突错误码',{error:{...error,code:'insufficient_quota'}}],
  ['未知错误码',{error:{...error,type:'backend_exception'}}],['仅文本',{error:{message:'internal_error'}}],
  ['附带字段',{error:{...error,usage:0}}],['非空参数',{error:{...error,param:'model'}}],
  ['无机器码',{error:{type:null,code:null}}],['类型错误',{error:{...error,code:500}}],
] as const) test('失败证据不足，不允许补发 · '+label,async()=>{
  assert.deepEqual(await attempt(Response.json(body,{status:500})),rejected)
})

test('拒绝重复键、转义同名键、无效编码、缺失正文和非 JSON 内容',async()=>{
  for(const body of ['{"error":{"type":"unknown","type":"internal_error"}}',
    '{"error":{"t\\u0079pe":"bad","type":"internal_error"}}','{"error":null,"error":{"type":"internal_error"}}',
    '{"error":',new Uint8Array([255,254]),null])
    assert.deepEqual(await attempt(new Response(body,{status:500,headers:json})),rejected)
  assert.deepEqual(await attempt(new Response(JSON.stringify({error}),{status:500})),rejected)
})

test('拒绝重定向、异源响应、矛盾长度和过长等待要求',async()=>{
  for(const extras of [{redirected:true},{url:'https://example.invalid/chat/completions'}]) {
    const response=Response.json({error},{status:500})
    for(const [field,value] of Object.entries(extras)) Object.defineProperty(response,field,{value})
    assert.deepEqual(await attempt(response),rejected)
  }
  for(const [field,value] of [['retry-after','31'],['retry-after','2, 3'],['content-length','1'],
    ['content-length','8193'],['content-length','-1']])
    assert.deepEqual(await attempt(Response.json({error},{status:500,headers:{[field]:value}})),rejected)
})

test('读取错误体只看完整回执，超长、断流和中途取消都不放行',async()=>{
  const slice=new TextEncoder().encode(JSON.stringify({error}))
  const response=(body:ReadableStream<Uint8Array>)=>new Response(body,{status:500,headers:json})
  const split=response(new ReadableStream({start(controller){
    controller.enqueue(slice.slice(0,3))
    controller.enqueue(slice.slice(3))
    controller.close()
  }}))
  assert.deepEqual(await attempt(split),{...rejected,retryAfterMs:1000})
  const partial=response(new ReadableStream({start(controller){
    controller.enqueue(new TextEncoder().encode('{"usage":{}}'))
    controller.enqueue(slice)
    controller.close()
  }}))
  const reader=partial.body?.getReader()
  assert.ok(reader)
  await reader.read()
  reader.releaseLock()
  assert.deepEqual(await attempt(partial),rejected)
  const failed=response(new ReadableStream({start(controller){controller.error(new Error('连接断开'))}}))
  assert.equal((await attempt(failed)).retryAfterMs,undefined)
  let cancelled=0
  const hanging=(large:boolean)=>response(new ReadableStream({
    start(controller){
      controller.enqueue(slice)
      if(large) controller.enqueue(new Uint8Array(8192))
    },
    cancel(){cancelled++},
  }))
  assert.deepEqual(await attempt(hanging(true)),rejected)
  const abort=new AbortController()
  setTimeout(()=>abort.abort(),10)
  assert.equal((await attempt(hanging(false),{signal:abort.signal})).failure,'cancelled')
  assert.equal((await attempt(hanging(false),{requestTimeoutMs:10})).failure,'timeout')
  assert.equal(cancelled,3)
})

test('普通请求不改变重试行为，协作请求保持正常用量和文本回执',async()=>{
  const signal=new AbortController().signal
  const failure=await modelStep(key,[],undefined,[],signal,async()=>Response.json({error},{status:500}),true,512)
  assert.deepEqual(failure,rejected)
  const message={role:'assistant',content:'{"answer":"完成"}'}
  const success=Response.json({choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:2,completion_tokens:3}})
  assert.deepEqual(await attempt(success),{inputTokens:2,outputTokens:3,value:message})
})
