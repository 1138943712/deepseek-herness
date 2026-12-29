import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { createPortalServer } from '../../apps/gateway/entry.ts'
import type { AdminStore } from '../../apps/gateway/agent-settings.ts'
import { limitsPath,type AgentLimits } from '../../packages/contracts/agent-limits.ts'
import { authPaths,pilotOrigin } from '../../packages/contracts/session.ts'
import { Reason } from '../../packages/contracts/enums.ts'

import { grade,cappedPolicy } from '../../apps/gateway/task-limits.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { isAgentLimits } from '../../packages/contracts/agent-limits.ts'

const defaults={configVersion:1,chat:3,lookup:6,analysis:12,team:20,project:32}

test('网关依据实际任务流程选档，项目与显式查询不走闲聊分配',()=>{
  assert.equal(grade('今天天气怎样','chat'),'chat')
  assert.equal(grade('列出最近的图片','lookup'),'lookup')
  assert.equal(grade('按数量汇总','task'),'analysis')
  assert.equal(grade('多智能体协作：请给我一份活动方案','chat'),'team')
  assert.equal(grade('核对CSV行数\n项目,数量\n甲,3','chat'),'lookup')
  assert.equal(grade('继续做任务','chat',true),'project')
})

for(const task of ['chat','lookup','analysis','team','project'] as const)
  for(const cap of [1,3,6,8,12,20,32])
    test('分级步数 '+task+' 与全局 '+cap+' 取更小值并保留原配置',()=>{
      const settings={...defaultAgentPolicy,maxSteps:cap}
      assert.deepEqual(cappedPolicy(settings,defaults,task),{...settings,maxSteps:Math.min(defaults[task],cap)})
      assert.equal(settings.maxSteps,cap)
    })

test('分级步数错误时不得回退为最大值',()=>{
  for(const n of [0,33,-1,1.1,Infinity,NaN,null,'1']) assert.equal(isAgentLimits({...defaults,chat:n}),false)
  assert.throws(()=>cappedPolicy(defaultAgentPolicy,{...defaults,configVersion:2},'chat'))
})

test('分级步数要求管理员身份和 CSRF，拒绝无效上限和陈旧版本',async t=>{
  const unused=async()=>assert.fail('不得访问其他管理接口')
  const audit:number[]=[]
  let reads=0,writes=0,invalid=false
  const initial={...defaults,chat:4,lookup:7,team:16}
  const data:AgentLimits={...defaults}
  const db:AdminStore={
    async verify(password){return password==='synthetic-only'},
    async audit(_id,_action,outcome){audit.push(outcome)},
    read:unused,save:unused,policy:unused,savePolicy:unused,costs:unused,overview:unused,deliveries:unused,
    async limits(_id,change) {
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
  async function check(expected:number,method='GET',body?:object,path:string=limitsPath) {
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
  await check(Reason.InvalidField,'GET',undefined,limitsPath+'?employeeId=101')
  for(const extra of [{employeeId:101},{chat:0},{lookup:-1},{team:33},{analysis:0.1},{project:'5'},{configVersion:'1'}])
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
