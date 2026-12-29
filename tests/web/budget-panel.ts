/** 新建 Chrome 上下文，所有请求拦截，验证预算、冲突和权限失效。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { adminPanel } from '../../apps/gateway/agent-settings-panel.ts'
import { agentCostsPath,agentDeliveriesPath,agentOverviewPath,agentPolicyPath,defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { budgetPath,type AgentBudget } from '../../packages/contracts/agent-budget.ts'
import { authPaths } from '../../packages/contracts/session.ts'
import { sampleCosts,sampleDeliveries,sampleOverview } from '../gateway/agent-settings-fixture.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  const data:AgentBudget={configVersion:1,taskCny:null,dayCny:null,parallelLimit:5}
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
        if(pathname===budgetPath) {
          if(!admin) return route.fulfill({status:403,body:'重新登录'})
          if(req.method()==='GET') {
            reads++
            return send(invalid?{...data,privateField:'敏感字段'}:data)
          }
          if(req.method()==='PATCH') {
            writes++
            if(stale) return route.fulfill({status:409,json:{code:40902,data:null,message:'配置过期'}})
            Object.assign(data,req.postDataJSON())
            data.configVersion++
            return send(data)
          }
        }
      }
    }
    errors.push(req.method()+' '+req.url())
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const read=page.locator('#budget-read'),save=page.locator('#budget-save'),task=page.locator('#task-cny')
  const wait=async (text:string)=>page.locator('#budget-note').filter({hasText:text}).waitFor()
  await page.waitForFunction(()=>!document.querySelector<HTMLInputElement>('#maxSteps')!.disabled)
  assert.equal(reads,0)
  await read.click()
  await wait('已读取')
  assert.equal(await task.inputValue(),'')
  assert.ok(await save.isDisabled())
  await task.fill('1e4')
  assert.ok(await save.isDisabled())
  await task.fill('0')
  assert.match(await page.locator('#budget-estimate').innerText(),/阻止新增请求/u)
  await page.locator('#day-cny').fill('12.3456')
  await page.locator('#parallel-limit').fill('1')
  await save.click()
  await wait('已保存')
  assert.deepEqual(data,{configVersion:2,taskCny:'0',dayCny:'12.3456',parallelLimit:1})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  await page.setViewportSize({width:1280,height:860})
  await task.fill('')
  stale=true
  await save.click()
  await wait('重新读取')
  assert.ok(await save.isDisabled())
  invalid=true
  await read.click()
  await page.waitForFunction(()=>!(document.getElementById('budget-read') as HTMLButtonElement).disabled)
  assert.equal(await task.inputValue(),'')
  assert.ok(await task.isDisabled())
  assert.equal(writes,2)
  admin=false
  await read.click()
  await page.getByRole('heading',{name:'重新登录'}).waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS 预算读取、空与零、精度、单路并发、版本冲突、异常格式和撤权清屏')
} finally {await browser.close()}
