import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { createPortalServer } from '../../apps/gateway/entry.ts'
import type { AdminStore } from '../../apps/gateway/agent-settings.ts'
import { budgetPath,type AgentBudget } from '../../packages/contracts/agent-budget.ts'
import { authPaths,pilotOrigin } from '../../packages/contracts/session.ts'
import { Reason } from '../../packages/contracts/enums.ts'

import { modelStep } from '../../apps/gateway/deepseek-chat.ts'

test('预算约束拒绝超限请求体、超长输出或非法输出上限',async()=>{
  const send:typeof fetch=async()=>assert.fail('不应向模型外发')
  for(const [length,max] of [[44000,2048],[8,8193],[8,0],[8,1.5]]) {
    const result=await modelStep('synthetic-only',[{role:'user',content:'文'.repeat(length)}],undefined,[],
      new AbortController().signal,send,false,max)
    assert.equal(result.msg,undefined)
  }
})

test('预算要求管理员身份和 CSRF，拒绝无效金额、并发和陈旧版本',async t=>{
  const unused=async()=>assert.fail('不得访问其他管理接口')
  const audit:number[]=[]
  let reads=0,writes=0,invalid=false
  const initial={configVersion:1,taskCny:'0.0000',dayCny:'999999.9999',parallelLimit:1}
  const data:AgentBudget={configVersion:1,taskCny:null,dayCny:null,parallelLimit:5}
  const db:AdminStore={
    async verify(password){return password==='synthetic-only'},
    async audit(_id,_action,outcome){audit.push(outcome)},
    read:unused,save:unused,policy:unused,savePolicy:unused,costs:unused,overview:unused,deliveries:unused,
    async budget(_id,change) {
      if(change) {
        if(data.configVersion!==change.configVersion) return
        assert.deepEqual(change,initial)
        Object.assign(data,change)
        writes++
        data.configVersion++
      } else reads++
      return invalid?{...data,privateField:'private'}:data
    },
    async close(){return},
  }
  const server=createPortalServer(undefined,pilotOrigin,db)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const {port}=address
  const headers={Host:new URL(pilotOrigin).host,Origin:pilotOrigin,Cookie:'','X-CSRF-Token':'','Content-Type':'application/json'}
  async function check(expected:number,method='GET',body?:object,path:string=budgetPath) {
    const result=await new Promise<string>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,method,path,headers,signal:AbortSignal.timeout(5000)},res=>{
        const cookie=res.headers['set-cookie']?.[0].split(';')[0]
        if(cookie) headers.Cookie=cookie
        let text=''
        res.on('data',chunk=>text+=chunk)
        res.on('end',()=>resolve(text))
      })
      req.on('error',reject)
      req.end(body?JSON.stringify(body):undefined)
    })
    const json=JSON.parse(result)
    assert.deepEqual(Object.keys(json).sort(),['code','data','message'])
    assert.equal(json.code,expected)
    if(expected!==200) assert.equal(json.data,null)
    return json.data
  }
  await check(Reason.Unauthenticated)
  headers['X-CSRF-Token']=(await check(200,'GET',undefined,authPaths.session)).csrf
  await check(200,'POST',{username:'admin',password:'synthetic-only'},authPaths.login)
  await check(Reason.Forbidden)
  await check(Reason.Forbidden,'PATCH',initial)
  headers['X-CSRF-Token']=(await check(200,'GET',undefined,authPaths.session)).csrf
  await check(Reason.InvalidField,'POST',initial)
  await check(Reason.InvalidField,'GET',undefined,budgetPath+'?employeeId=101')
  for(const extra of [{employeeId:101},{taskCny:0},{taskCny:'-1'},{taskCny:'0.00001'},{dayCny:'01'},
    {dayCny:'1e-2'},{dayCny:'1000000'},{parallelLimit:6},{parallelLimit:0},{parallelLimit:1.1},{configVersion:'1'}])
    await check(Reason.InvalidField,'PATCH',{...initial,...extra})
  assert.equal(reads,0)
  assert.equal(writes,0)
  assert.deepEqual(await check(200),data)
  assert.deepEqual(await check(200,'PATCH',initial),{...initial,configVersion:2})
  await check(Reason.StaleVersion,'PATCH',initial)
  assert.equal(writes,1)
  assert.equal(reads,1)
  invalid=true
  await check(Reason.Unavailable)
  assert.ok(audit.length>=10)
})
