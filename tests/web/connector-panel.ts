/** 全部请求由测试拦截，发现工具、勾选与撤销均不触发外部调用。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { adminPanel } from '../../apps/gateway/agent-settings-panel.ts'
import { agentCostsPath,agentDeliveriesPath,agentOverviewPath,agentPolicyPath,defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { connectorsPath,type ConnectorList } from '../../packages/contracts/connectors.ts'
import { authPaths } from '../../packages/contracts/session.ts'
import { sampleCosts,sampleDeliveries,sampleOverview } from '../gateway/agent-settings-fixture.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  const data:ConnectorList={configVersion:1,manifestHash:'a'.repeat(64),enabled:[],items:[
    {id:'sales',label:'销售汇总',typeCode:10,slots:[10],columns:['笔数','合计元'],timeoutMs:800},
    {id:'stock',label:'库存汇总',typeCode:20,slots:[20],columns:['件数'],timeoutMs:1500},
  ]}
  let reads=0,writes=0,stale=false,invalid=false,admin=true
  await page.route('**/*',async route=>{
    const req=route.request(),{pathname,origin}=new URL(req.url())
    const send=(data:unknown)=>route.fulfill({json:{code:200,data,message:'成功'}})
    if(origin==='http://workspace.test') {
      if(pathname==='/portal')
        return route.fulfill({contentType:'text/html; charset=utf-8',body:admin?adminPanel():'<h1>重新登录</h1>'})
      if(pathname===authPaths.session) return send({username:'admin',csrf:'fresh',canManageAgent:true})
      if(req.headers()['x-csrf-token']==='fresh') {
        if(pathname===agentPolicyPath) return send({...defaultAgentPolicy,configVersion:data.configVersion})
        if(pathname===agentCostsPath) return send(sampleCosts)
        if(pathname===agentOverviewPath) return send(sampleOverview)
        if(pathname===agentDeliveriesPath) return send(sampleDeliveries)
        if(pathname===connectorsPath) {
          if(!admin) return route.fulfill({status:403,body:'重新登录'})
          if(req.method()==='GET') {
            reads++
            return send(invalid?{...data,privateField:'敏感字段'}:data)
          }
          if(req.method()==='PATCH') {
            writes++
            assert.deepEqual(req.postDataJSON(),{configVersion:data.configVersion,manifestHash:data.manifestHash,
              enabled:writes===1?['sales']:[]})
            if(stale) return route.fulfill({status:409,json:{code:40902,data:null,message:'版本已变更'}})
            data.configVersion++
            data.enabled=req.postDataJSON().enabled
            return send(data)
          }
        }
      }
    }
    errors.push(req.method()+' '+req.url())
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const status=page.locator('#connector-status')
  const find=page.getByRole('button',{name:'发现工具'})
  const save=page.getByRole('button',{name:'保存工具授权'})
  const sales=page.locator('#connector-grid').getByRole('checkbox',{name:'销售汇总'})
  await page.getByText('设置适用于全部员工工作区。').waitFor()
  assert.equal(reads,0)
  assert.ok(await save.isDisabled())
  await find.click()
  await sales.waitFor()
  assert.ok(!await sales.isChecked())
  assert.match(await page.locator('#connector-grid').innerText(),/MCP · 工作区 B · 1\.5 秒 · 件数/u)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await sales.check()
  await save.click()
  await status.filter({hasText:'已保存'}).waitFor()
  assert.deepEqual(data.enabled,['sales'])
  assert.ok(await sales.isChecked())
  assert.ok(await save.isDisabled())
  stale=true
  await sales.uncheck()
  await save.click()
  await status.filter({hasText:'未确认保存结果'}).waitFor()
  assert.equal(await sales.count(),0)
  assert.equal(writes,2)
  stale=false
  await find.click()
  await sales.uncheck()
  await save.click()
  await status.filter({hasText:'已保存'}).waitFor()
  assert.deepEqual(data.enabled,[])
  assert.equal(writes,3)
  invalid=true
  await find.click()
  await status.filter({hasText:'读取失败'}).waitFor()
  assert.equal(await sales.count(),0)
  assert.doesNotMatch(await page.locator('body').innerText(),/敏感字段/u)
  assert.equal(reads,3)
  admin=false
  await find.click()
  await page.getByRole('heading',{name:'重新登录'}).waitFor()
  assert.deepEqual(errors,[])
  console.log('管理页验证通过，发现、授权、撤销、冲突、畸形回执和权限失效。')
} finally {await browser.close()}
