import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { test } from 'node:test'
import { agentSettingsPath, isAgentSettings } from '../../packages/contracts/agent-settings.ts'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'
import { authPaths, pilotOrigin } from '../../packages/contracts/session.ts'
import { createPortalServer } from '../../apps/gateway/entry.ts'
import type { AdminStore } from '../../apps/gateway/agent-settings.ts'

test('恢复配置只接受整小时和期望版本，拒绝权限、账号或多余字段',()=>{
  for (const recoveryHours of [1,24,48,168]) assert.ok(isAgentSettings({recoveryHours,configVersion:1}))
  for (const recoveryHours of [-1,0,0.5,1.2,'24',169,null,undefined]) assert.ok(!isAgentSettings({recoveryHours,configVersion:1}))
  for (const configVersion of [-1,0,'1',null,0.1,2147483648]) assert.ok(!isAgentSettings({recoveryHours:24,configVersion}))
  for (const extra of [{employeeId:'101'},{isAdmin:true},{username:'admin'}])
    assert.ok(!isAgentSettings({recoveryHours:24,configVersion:1,...extra}))
})

test('仅回环入口识别独立 admin，回环登录不授予员工权限或局域网访问',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const audit:number[][]=[]
  const state={recoveryHours:24,configVersion:1}
  let attempts=0
  const db:AdminStore={
    async verify(password){attempts++;return password==='test-fixture'},
    async audit(_id,action,outcome,reason){audit.push([action,outcome,reason??0])},
    async read(){return {...state}},
    async save(_id,input){
      if (state.configVersion!==input.configVersion) return
      state.configVersion++
      state.recoveryHours=input.recoveryHours
      return {...state}
    },
    async close(){return},
  }
  async function start(origin:string) {
    const server=createPortalServer(undefined,origin,db)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>server.close())
    const address=server.address()
    assert.ok(address && typeof address==='object')
    const port=address.port
    return async function send(path:string,expected:number,cookie='',csrf='',data?:object,method=data?'POST':'GET') {
      const response=await new Promise<{status?:number;body:string;cookie:string;policy?:string}>((resolve,reject)=>{
        const req=request({host:'127.0.0.1',port,path,method,headers:{
          Host:new URL(origin).host,Origin:origin,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json',
        },signal:AbortSignal.timeout(5000)},res=>{
          let body=''
          res.on('data',chunk=>{body+=chunk})
          res.on('end',()=>resolve({status:res.statusCode,body,cookie:res.headers['set-cookie']?.[0].split(';')[0]??'',
            policy:String(res.headers['content-security-policy']??'')}))
        })
        req.on('error',reject)
        req.end(data?JSON.stringify(data):undefined)
      })
      if (path==='/portal') {
        assert.equal(response.status,200)
        if (response.body.includes('Agent 管理')) assert.match(response.policy??'',/frame-ancestors 'none'/)
        return {body:response.body,cookie:response.cookie,data:null}
      }
      const json=JSON.parse(response.body)
      assert.deepEqual(Object.keys(json).sort(),['code','data','message'])
      assert.equal(json.code,expected)
      assert.equal(response.status,expected===200?200:Math.floor(expected/100))
      if(expected!==200)assert.equal(json.data,null)
      return {body:'',cookie:response.cookie,data:json.data}
    }
  }
  const local=await start(pilotOrigin)
  const remote=await start('http://192.168.1.10:18681')
  const form={username:'admin',password:'test-fixture'}
  const lan=await remote(authPaths.session,200)
  await remote(authPaths.login,Reason.Unauthenticated,lan.cookie,lan.data.csrf,form)
  assert.equal(attempts,0)
  const guest=await local(authPaths.session,200)
  await local(agentSettingsPath,Reason.Unauthenticated)
  await local(authPaths.login,Reason.Forbidden,guest.cookie,'',form)
  await local(authPaths.login,Reason.Unauthenticated,guest.cookie,guest.data.csrf,{...form,password:'wrong'})
  const {cookie}=await local(authPaths.login,200,guest.cookie,guest.data.csrf,form)
  const {data:user}=await local(authPaths.session,200,cookie)
  assert.equal(user.username,'admin')
  assert.equal(user.canManageAgent,true)
  assert.match((await local('/portal',200,cookie)).body,/Agent 管理/)
  assert.doesNotMatch((await local('/portal',200,cookie)).body,/<iframe|我的文件|我的记忆/)
  assert.doesNotMatch((await remote('/portal',200,cookie)).body,/Agent 管理/)
  await remote(agentSettingsPath,Reason.Unauthenticated,cookie,user.csrf)
  for (const path of ['/','/api/v1/memories','/api/v1/image-tasks','/api/v1/assets','/api/v1/agent-receipts'])
    await local(path,Reason.Forbidden,cookie,user.csrf)
  const old={recoveryHours:24,configVersion:1}
  assert.deepEqual((await local(agentSettingsPath,200,cookie,user.csrf)).data,old)
  const change={recoveryHours:48,configVersion:1}
  await local(agentSettingsPath,Reason.Forbidden,cookie,'',change,'PATCH')
  await local(agentSettingsPath,Reason.InvalidField,cookie,user.csrf,{...change,employeeId:'101'},'PATCH')
  assert.deepEqual(state,old)
  const next=await local(agentSettingsPath,200,cookie,user.csrf,change,'PATCH')
  assert.deepEqual(next.data,{recoveryHours:48,configVersion:2})
  await local(agentSettingsPath,Reason.StaleVersion,cookie,user.csrf,{...change,recoveryHours:12},'PATCH')
  assert.deepEqual(state,next.data)
  await local(authPaths.logout,200,cookie,user.csrf,undefined,'POST')
  await local(agentSettingsPath,Reason.Unauthenticated,cookie,user.csrf)
  assert.deepEqual(audit[0],[AuditAction.Login,AuditOutcome.Denied,Reason.Unauthenticated])
  assert.deepEqual(audit.at(-1),[AuditAction.Logout,AuditOutcome.Success,0])

  const retry=await local(authPaths.session,200)
  const again=await local(authPaths.login,200,retry.cookie,retry.data.csrf,form)
  t.mock.timers.tick(29*60_000)
  const access=await local(authPaths.session,200,again.cookie)
  assert.equal(access.data.canManageAgent,true)
  // 管理页面后台心跳不能无限续期。
  t.mock.timers.tick(60_000)
  await local(agentSettingsPath,Reason.Unauthenticated,again.cookie,access.data.csrf)
  const expired=await local(authPaths.session,200,again.cookie)
  assert.equal(expired.data.username,null)
  assert.equal(expired.data.canManageAgent,undefined)
  for (let i=0;i<6;i++) await local(authPaths.login,Reason.Unauthenticated,expired.cookie,expired.data.csrf,{...form,password:'wrong'})
  await local(authPaths.login,Reason.TooFrequent,expired.cookie,expired.data.csrf,form)
  assert.deepEqual(audit.at(-1),[AuditAction.Login,AuditOutcome.Denied,Reason.TooFrequent])
})
