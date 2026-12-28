/** 在独立无头浏览器内拦截全部请求，只使用合成配置和登录会话。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { portal } from '../../apps/gateway/portal.ts'
import { adminPanel } from '../../apps/gateway/agent-settings-panel.ts'
import { agentSettingsPath, isAgentSettings } from '../../packages/contracts/agent-settings.ts'
import { authPaths } from '../../packages/contracts/session.ts'
import { Reason } from '../../packages/contracts/enums.ts'

const browser = await chromium.launch({ channel:'chrome',headless:true })
try {
  const page = await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
  page.setDefaultTimeout(6500)
  const unexpected:string[] = []
  page.on('pageerror',error=>unexpected.push(error.message))
  let signedIn=false
  let saved={recoveryHours:24,configVersion:1}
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
        if (pathname===agentSettingsPath && method==='GET') return success(saved)
        if (pathname===agentSettingsPath && method==='PATCH') {
          writes++
          const change:unknown=req.postDataJSON()
          assert.ok(isAgentSettings(change))
          if (change.configVersion!==saved.configVersion)
            return route.fulfill({status:409,json:{code:Reason.StaleVersion,data:null,message:'配置已变更'}})
          saved={recoveryHours:change.recoveryHours,configVersion:saved.configVersion+1}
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
  for (const value of ['','0','1.5','169','24']) {
    await input.fill(value)
    assert.ok(await save.isDisabled())
  }
  await input.fill('48')
  await save.click()
  await page.getByText('当前生效 48 小时').waitFor()
  assert.deepEqual(saved,{recoveryHours:48,configVersion:2})
  saved={recoveryHours:12,configVersion:3}
  await input.fill('72')
  await save.click()
  await page.getByText(/输入已保留/).waitFor()
  assert.equal(await input.inputValue(),'72')
  assert.equal(await page.locator('#current').innerText(),'当前生效 12 小时')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  await page.setViewportSize({width:1280,height:800})
  dropReply=true
  await save.click()
  await page.getByText(/未能确认结果/).waitFor()
  assert.ok(await save.isDisabled())
  assert.equal(writes,3)
  await page.locator('#reload').click()
  await page.getByText('当前生效 72 小时').waitFor()
  assert.equal(writes,3)
  await page.locator('#logout').click()
  await page.locator('#username').waitFor()
  assert.equal(await input.count(),0)
  assert.equal(signedIn,false)
  assert.deepEqual(unexpected,[])
  console.log('独立管理页通过合成会话测试，已核对登录、响应式布局、校验、保存、冲突、回执丢失和退出。')
} finally {
  await browser.close()
}
