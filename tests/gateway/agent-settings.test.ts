import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { agentCostsPath, isAgentCosts, agentDeliveriesPath, isAgentDeliveries, deliveryReasonCodes, deliveryReasonLabels,
  agentPolicyPath, agentOverviewPath, agentSettingsPath, defaultAgentPolicy, isAgentSettings, deliveryOutcomeCodes, deliveryOutcomeLabels,
  isAgentPolicy, isAgentOverview, agentPolicyRegistry } from '../../packages/contracts/agent-settings.ts'
import { parseAgentPolicy } from '../../apps/gateway/agent-settings-runtime.ts'
import { sampleCosts, sampleDeliveries, sampleOverview } from './agent-settings-fixture.ts'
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

test('v15 执行策略严格校验预算、字段、布尔开关和工具名，拒绝旧快照和未知编码',()=>{
  const policy=defaultAgentPolicy
  assert.ok(isAgentPolicy(policy))
  assert.ok(isAgentPolicy({...policy,maxSteps:12,budgetMs:180000,requestTimeoutMs:90000,maxTokens:8192}))
  assert.ok(isAgentPolicy({...policy,maxSteps:1,budgetMs:5000,requestTimeoutMs:1000,maxTokens:256,readRetries:0}))
  for (const invalid of [{employeeId:'101'},{model:'another'},{tools:{...policy.tools,execute:true}},{tools:{}},
    {tools:{...policy.tools,calculate:1}},{memoryEnabled:0},{maxSteps:13},{budgetMs:180001},{maxTokens:8193},
    {requestTimeoutMs:90100},{budgetMs:5000,requestTimeoutMs:5001},{maxCorrections:2},{maxReplans:3},
    {readRetries:3},{maxSteps:0},{maxTokens:255},{readRetries:1.5},{configVersion:0},{recoveryHours:'1'}])
    assert.ok(!isAgentPolicy({...policy,...invalid}))
  const {tools,...fields}=policy
  assert.deepEqual(parseAgentPolicy({...fields,disabledTools:[10,50]}),
    {...policy,tools:{...tools,list_personal_preferences:false,calculate:false}})
  for (const disabledTools of [[90,90],[13],['10'],null]) assert.throws(()=>parseAgentPolicy({...fields,disabledTools}))
  assert.throws(()=>parseAgentPolicy(null))
  assert.ok(isAgentOverview(sampleOverview))
  for (const extra of [{employeeId:101},{tasks:-2},{completed:7},{avgMs:'13'},{events:[{...sampleOverview[0].events[0],detail:'hidden'}]}])
    assert.ok(!isAgentOverview([{...sampleOverview[0],...extra},...sampleOverview.slice(1)]))
})

test('v15 数字工具码和步骤事件码原义保留，v17 和 v18 新增事件与 SQL 约束和列注释逐码一致',()=>{
  const source=readFileSync('db/migrations/015-agent-policy.sql','utf8')
  for (const {field,codes,labels,introducedIn} of Object.values(agentPolicyRegistry)) {
    assert.equal(introducedIn,15)
    const line=source.split('\n').find(row=>row.startsWith('COMMENT ON COLUMN '+field+' IS '))
    assert.ok(line)
    assert.equal(new Set(Object.values(codes)).size,Object.keys(codes).length)
    const legacy=[...line.matchAll(/(\d+)=([^，。]+)/gu)].map(([,code,label])=>[Number(code),label])
    const step=agentPolicyRegistry.step
    const newCodes:number[]=field===step.field ?
      [...step.addedIn17,...step.addedIn18].map(name=>step.codes[name]) : []
    const values=Object.values(codes)
    const expected=values.filter(code=>!newCodes.includes(code))
    assert.deepEqual(legacy,expected.map(code=>[code,labels[code]]))
    assert.equal(Object.keys(labels).length,values.length)
    if (!newCodes.length) continue
    let previous=line
    for (const [migration,rollback,added] of [
      ['017-agent-diagnostics','agent-diagnostics',step.addedIn17],
      ['018-agent-quality','agent-quality',step.addedIn18],
    ] as const) {
      expected.push(...added.map(name=>step.codes[name]))
      const sql=readFileSync('db/migrations/'+migration+'.sql','utf8')
      const current=sql.split('\n').find(row=>row.startsWith('COMMENT ON COLUMN '+field+' IS '))
      assert.ok(current)
      assert.deepEqual([...current.matchAll(/(\d+)=([^，。]+)/gu)].map(([,code,label])=>[Number(code),label]),
        expected.map(code=>[code,labels[code]]))
      assert.deepEqual(sql.match(/CHECK\(kind_code IN \(([\d,]+)\)\)/u)?.[1].split(',').map(Number),expected)
      assert.ok(readFileSync('db/rollback-'+rollback+'.sql','utf8').includes(previous))
      previous=current
    }
    assert.deepEqual(expected,values)
  }
})

test('汇总允许完整事件分组，仍拒绝多余字段和字符串数字',()=>{
  const groups=Object.values(agentPolicyRegistry.step.codes).flatMap(kind=>
    [null,...Object.values(agentPolicyRegistry.tool.codes)].map(tool=>({kind,tool,count:1,avgMs:null})))
  const sample=(events:unknown[])=>[{...sampleOverview[0],events},...sampleOverview.slice(1)]
  assert.ok(isAgentOverview(sample(groups)))
  assert.ok(!isAgentOverview(sample([...groups,groups[0]])))
  assert.ok(!isAgentOverview(sample([{...groups[0],kind:'170'}])))
  assert.ok(!isAgentOverview(sample([{...groups[0],kind:170,error:'原文'}])))
})

test('匿名费用契约区分实扣零和未知，拒绝重复汇总、金额越界、用量矛盾或夹带身份',()=>{
  assert.ok(isAgentCosts(sampleCosts))
  const [first,,missing]=sampleCosts.groups
  const one=(fields:object)=>({...sampleCosts,groups:[{...first,...fields}]})
  assert.ok(isAgentCosts({...sampleCosts,groups:[]}))
  assert.ok(isAgentCosts(one({templateVersion:999})))
  assert.ok(isAgentCosts(one({cost:'9007199254740993.1234567890'})))
  for(const fields of [{employeeId:'101'},{providerRequestId:'不可见'},{modelId:'unknown'},{inputTokens:-1},{outputTokens:null},
    {templateVersion:'30'},{priceVersion:'10'},{priceVersion:null},{cacheHitTokens:101},{cacheMissTokens:null},
    {cacheCount:0},{usageCount:0},{completed:3},{failed:0},{calls:1},{pending:1},{completed:Number.MAX_SAFE_INTEGER+1},
    {estimateCount:0},{failedEstimateCount:2},{failedEstimatedCost:'200'},{estimatedCost:0},{estimatedCost:null},
    {billedCount:0},{billedCount:3},{cost:0},{cost:null},{cost:'1.00000000001'},{cost:'-1'},{cost:'1e3'},{cost:'NaN'}])
    assert.ok(!isAgentCosts(one(fields)),JSON.stringify(fields))
  for(const extra of [{currency:'USD'},{windowHours:1},{groups:[missing,missing]},{groups:[{...missing,cost:'0'}]},
    {groups:[{...missing,estimatedCost:'0'}]},{groups:null},{employeeId:'101'}])
    assert.ok(!isAgentCosts({...sampleCosts,...extra}))
})

test('v20 未交付原因、交付结果与 SQL 约束及中文注释逐码一致',()=>{
  const sql=readFileSync('db/migrations/020-agent-delivery.sql','utf8')
  const reasons=Object.values(deliveryReasonCodes)
  const outcomes=Object.values(deliveryOutcomeCodes)
  assert.deepEqual(sql.match(/CHECK\s*\(delivery_reason_code IN \(([\d,]+)\)\)/u)?.[1].split(',').map(Number),reasons)
  const notes=sql.match(/COMMENT ON (?:COLUMN app\.agent_step_event\.delivery_reason_code|FUNCTION app\.agent_delivery_summary) [^;]+;/gu)
  assert.ok(notes)
  const rows=[...notes.join('').matchAll(/(\d+)=([^，。]+)/gu)].map(([,code,label])=>[Number(code),label])
  const labels=Object.entries(deliveryReasonLabels).map(([code,label])=>[Number(code),label])
  assert.deepEqual(rows,[...labels.slice(0,reasons.length),...outcomes.map(code=>[code,deliveryOutcomeLabels[code]]),...labels.slice(reasons.length)])
})

test('按整轮区分未交付和调用异常，校验主因、估价与实扣覆盖，禁止重复分组和身份字段',()=>{
  assert.ok(isAgentDeliveries(sampleDeliveries))
  assert.ok(isAgentDeliveries({...sampleDeliveries,groups:[]}))
  const [delivered,failed,,,unknown]=sampleDeliveries.groups
  const one=(fields:object)=>({...sampleDeliveries,groups:[{...failed,...fields}]})
  for(const code of Object.values(deliveryReasonCodes)) assert.ok(deliveryReasonLabels[code])
  for(const reasonCode of [...Object.keys(deliveryReasonLabels).map(Number),999]) assert.ok(isAgentDeliveries(one({reasonCode})))
  assert.ok(isAgentDeliveries(one({outcomeCode:999,reasonCode:null})))
  assert.ok(isAgentDeliveries(one({cost:'9007199254740993.1234567890'})))
  for(const fields of [{employeeId:'101'},{prompt:'不可见'},{runId:42},{reasonCode:null},{reasonCode:'30'},
    {reasonCode:0},{reasonCode:-10},{outcomeCode:0},{outcomeCode:'20'},{outcomeCode:10},{outcomeCode:30},
    {outcomeCode:40},{runs:0},{runs:1.5},{runs:Number.MAX_SAFE_INTEGER+1},{calls:-1},{failedCalls:6},
    {estimateCount:6},{estimateCount:0},{unestimatedRuns:2},{unestimatedRuns:0},{estimatedCost:null},
    {estimatedCost:'1e-10'},{estimatedCost:'0.00000000001'},{billedCount:6},{billedCount:0},{cost:0},
    {cost:'-0.01'},{cost:null},{unbilledRuns:3},{unbilledRuns:0}]) assert.ok(!isAgentDeliveries(one(fields)),JSON.stringify(fields))
  for(const extra of [{employeeId:101},{windowHours:1},{currency:'USD'},{groups:null},{groups:[delivered,delivered]},
    {groups:[failed,{...failed,runs:3}]},{groups:[{...unknown,cost:'0'}]}])
    assert.ok(!isAgentDeliveries({...sampleDeliveries,...extra}))
})

test('仅回环入口识别独立 admin，回环登录不授予员工权限或局域网访问',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const audit:number[][]=[]
  const state={recoveryHours:24,configVersion:1}
  let policy=structuredClone(defaultAgentPolicy)
  let attempts=0
  let deliveryReads=0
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
    async policy(){return {...policy,...state}},
    async overview(){return sampleOverview},
    async costs(){return sampleCosts},
    async deliveries(){
      deliveryReads++
      return deliveryReads===1?sampleDeliveries:{...sampleDeliveries,employeeId:101}
    },
    async savePolicy(_id,value) {
      if (state.configVersion!==value.configVersion) return
      state.configVersion++
      state.recoveryHours=value.recoveryHours
      policy={...value,...state}
      return policy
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
  for (const path of [agentPolicyPath,agentOverviewPath,agentCostsPath,agentDeliveriesPath]) {
    await remote(path,Reason.Unauthenticated,cookie,user.csrf)
    await local(path,Reason.Forbidden,cookie)
    await local(path+'?employeeId=101',Reason.InvalidField,cookie,user.csrf)
    await local(path,Reason.InvalidField,cookie,user.csrf,change,'PATCH')
  }
  assert.deepEqual((await local(agentOverviewPath,200,cookie,user.csrf)).data,sampleOverview)
  assert.deepEqual((await local(agentCostsPath,200,cookie,user.csrf)).data,sampleCosts)
  await local(agentCostsPath,Reason.InvalidField,cookie,user.csrf,{},'POST')
  await local(agentCostsPath,Reason.InvalidField,cookie,user.csrf,undefined,'DELETE')
  await local(agentDeliveriesPath,Reason.InvalidField,cookie,user.csrf,{},'POST')
  await local(agentDeliveriesPath,Reason.InvalidField,cookie,user.csrf,undefined,'DELETE')
  assert.equal(deliveryReads,0)
  assert.deepEqual((await local(agentDeliveriesPath,200,cookie,user.csrf)).data,sampleDeliveries)
  await local(agentDeliveriesPath,Reason.Unavailable,cookie,user.csrf)
  assert.deepEqual(audit.at(-1),[AuditAction.Operations,AuditOutcome.Error,Reason.Unavailable])
  const latest={...policy,...state}
  assert.deepEqual((await local(agentPolicyPath,200,cookie,user.csrf)).data,latest)
  await local(agentPolicyPath,Reason.InvalidField,cookie,user.csrf,{...latest,model:'forged'},'PATCH')
  const edit={...latest,maxSteps:11,memoryEnabled:false,tools:{...latest.tools,aggregate_data:false}}
  const saved=await local(agentPolicyPath,200,cookie,user.csrf,edit,'PATCH')
  assert.deepEqual(saved.data,{...edit,configVersion:3})
  await local(agentPolicyPath,Reason.StaleVersion,cookie,user.csrf,edit,'PATCH')
  assert.deepEqual((await local(agentSettingsPath,200,cookie,user.csrf)).data,{recoveryHours:48,configVersion:3})
  await local(authPaths.logout,200,cookie,user.csrf,undefined,'POST')
  await local(agentSettingsPath,Reason.Unauthenticated,cookie,user.csrf)
  await local(agentCostsPath,Reason.Unauthenticated,cookie,user.csrf)
  await local(agentDeliveriesPath,Reason.Unauthenticated,cookie,user.csrf)
  assert.equal(deliveryReads,2)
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
