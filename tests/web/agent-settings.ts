/** 在独立无头浏览器内拦截全部请求，只使用合成配置和登录会话。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { portal } from '../../apps/gateway/portal.ts'
import { adminPanel } from '../../apps/gateway/agent-settings-panel.ts'
import { agentPolicyPath, agentOverviewPath, defaultAgentPolicy, isAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { sampleOverview } from '../gateway/agent-settings-fixture.ts'
import { authPaths } from '../../packages/contracts/session.ts'
import { Reason } from '../../packages/contracts/enums.ts'

const browser = await chromium.launch({ channel:'chrome',headless:true })
try {
  const page = await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
  page.setDefaultTimeout(6500)
  const unexpected:string[] = []
  page.on('pageerror',error=>unexpected.push(error.message))
  let signedIn=false
  let saved=structuredClone(defaultAgentPolicy)
  const overview=structuredClone(sampleOverview)
  overview[0].events.push({kind:170,tool:80,count:3,avgMs:null},{kind:180,tool:null,count:2,avgMs:null},
    {kind:240,tool:null,count:4,avgMs:null},{kind:250,tool:null,count:1,avgMs:null},
    {kind:260,tool:null,count:4,avgMs:null},{kind:270,tool:null,count:2,avgMs:null},
    {kind:280,tool:null,count:1,avgMs:null},{kind:290,tool:null,count:1,avgMs:null})
  overview[1].events.push({kind:250,tool:null,count:2,avgMs:null})
  overview[2].events.push({kind:230,tool:null,count:1,avgMs:null})
  let badOverview=false
  let writes=0
  let dropReply=false
  await page.route('**/*', async route=>{
    const req=route.request()
    const {origin,pathname}=new URL(req.url())
    const method=req.method()
    const csrf=req.headers()['x-csrf-token']
    const success=(data:unknown)=>route.fulfill({json:{code:200,data,message:'成功'}})
    if (origin==='http://workspace.test') {
      if (pathname==='/portal' && method==='GET')
        return route.fulfill({contentType:'text/html; charset=utf-8',body:signedIn?adminPanel():portal()})
      if (pathname===authPaths.session && method==='GET')
        return success(signedIn?{username:'admin',csrf:'fresh',canManageAgent:true}:{username:null,csrf:'guest'})
      if (pathname===authPaths.login && method==='POST' && !signedIn && csrf==='guest') {
        assert.deepEqual(req.postDataJSON(),{username:'admin',password:'fixture'})
        signedIn=true
        return success(null)
      }
      if (signedIn && csrf==='fresh') {
        if (pathname===authPaths.logout && method==='POST') {
          signedIn=false
          return success(null)
        }
        if (pathname===agentOverviewPath && method==='GET') return success(badOverview?{}:overview)
        if (pathname===agentPolicyPath && method==='GET') return success(saved)
        if (pathname===agentPolicyPath && method==='PATCH') {
          writes++
          const change:unknown=req.postDataJSON()
          assert.ok(isAgentPolicy(change))
          if (change.configVersion!==saved.configVersion)
            return route.fulfill({status:409,json:{code:Reason.StaleVersion,data:null,message:'配置已变更'}})
          saved={...change,configVersion:saved.configVersion+1}
          if (dropReply) return route.abort()
          return success(saved)
        }
      }
    }
    unexpected.push(method+' '+pathname)
    return route.abort()
  })
  await page.goto('http://workspace.test/portal')
  await page.locator('#username').fill('admin')
  await page.locator('#password').fill('fixture')
  await page.locator('#login').click()
  await page.getByRole('heading',{name:'Agent 管理'}).waitFor()
  const input=page.getByLabel('恢复有效期')
  const save=page.getByRole('button',{name:'保存设置'})
  await page.getByText('当前生效 24 小时').waitFor()
  assert.equal(await input.inputValue(),'24')
  assert.equal(await page.locator('iframe').count(),0)
  await page.getByText('异常汇总',{exact:true}).waitFor()
  assert.match(await page.locator('#dashboard').innerText(),/75.0%/)
  assert.match(await page.locator('#dashboard').innerText(),/83.3%/)
  assert.match(await page.locator('#dashboard').innerText(),/340 \/ 0/)
  const details=page.getByRole('table',{name:'协作异常明细'})
  assert.match(await details.innerText(),/工具回执结构异常\s+查找重复\s+3/u)
  assert.match(await details.innerText(),/非空参数\s+—\s+2/u)
  assert.match(await page.locator('#dashboard').innerText(),/自主协作 4 次 · 本地完成 1 次/u)
  assert.match(await page.locator('#dashboard').innerText(),/已保存任务约束 4 次 · 答案校验通过 2 次 · 答案校验修正 1 次 · 答案需要澄清 1 次/u)
  assert.doesNotMatch(await page.getByRole('table',{name:'异常汇总'}).innerText(),/非空参数|自主协作|本地完成|任务约束|答案/u)
  await page.getByLabel('查看日期').selectOption({index:1})
  await page.getByText('当日暂无异常记录。').waitFor()
  assert.equal(await details.count(),0)
  assert.match(await page.locator('#dashboard').innerText(),/自主协作 0 次 · 本地完成 2 次/u)
  assert.doesNotMatch(await page.locator('#dashboard').innerText(),/已保存任务约束|答案校验|答案需要澄清/u)
  await page.getByLabel('查看日期').selectOption({index:2})
  assert.match(await details.innerText(),/结构化答复异常/u)
  assert.doesNotMatch(await page.locator('#dashboard').innerText(),/当日暂无异常记录/u)
  badOverview=true
  await page.locator('#refresh').click()
  await page.getByText(/统计暂不可用/).waitFor()
  assert.equal(await page.locator('#dashboard').innerText(),'')
  assert.ok(await input.isEnabled())
  badOverview=false
  await page.locator('#refresh').click()
  await page.getByText('异常汇总',{exact:true}).waitFor()
  for (const value of ['','0','1.5','169','24']) {
    await input.fill(value)
    assert.ok(await save.isDisabled())
  }
  await input.fill('48')
  await page.locator('#budgetMs').fill('40000')
  assert.ok(await save.isDisabled())
  await page.locator('#requestTimeoutMs').fill('30000')
  await page.locator('#maxSteps').fill('12')
  await page.locator('#maxTokens').fill('2048')
  await page.locator('#memoryEnabled').uncheck()
  assert.ok(await page.locator('#get_preference').isDisabled())
  await page.locator('#calculate').uncheck()
  await save.click()
  await page.getByText('当前生效 48 小时').waitFor()
  assert.deepEqual(saved,{...defaultAgentPolicy,recoveryHours:48,configVersion:2,maxSteps:12,budgetMs:40000,
    requestTimeoutMs:30000,maxTokens:2048,memoryEnabled:false,tools:{...defaultAgentPolicy.tools,calculate:false}})
  saved={...saved,recoveryHours:12,configVersion:3,maxSteps:6,tools:{...saved.tools,find_duplicates:false}}
  await input.fill('72')
  await save.click()
  await page.getByText(/输入已保留/).waitFor()
  assert.equal(await input.inputValue(),'72')
  assert.equal(await page.locator('#maxSteps').inputValue(),'6')
  assert.ok(!(await page.locator('#find_duplicates').isChecked()))
  assert.equal(await page.locator('#current').innerText(),'当前生效 12 小时')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  await page.setViewportSize({width:1280,height:800})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1280)
  dropReply=true
  await save.click()
  await page.getByText(/未能确认结果/).waitFor()
  assert.ok(await save.isDisabled())
  assert.equal(writes,3)
  await page.locator('#reload').click()
  await page.getByText('当前生效 72 小时').waitFor()
  assert.equal(writes,3)
  assert.equal(saved.tools.find_duplicates,false)
  assert.equal(saved.maxSteps,6)
  await page.locator('#logout').click()
  await page.locator('#username').waitFor()
  assert.equal(await input.count(),0)
  assert.equal(signedIn,false)
  assert.deepEqual(unexpected,[])
  console.log('独立管理页通过合成会话测试，已核对登录、双视口、运行统计、异常汇总、工具和记忆开关、预算、冲突、回执丢失和退出。')
} finally {
  await browser.close()
}
