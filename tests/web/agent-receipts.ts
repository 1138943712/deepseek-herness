/** 模拟重载后的 Harness 视图，所有响应在浏览器中拦截，不连接现有实例或服务商。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { portal } from '../../apps/gateway/portal.ts'
import { interruptedChat } from '../../packages/contracts/chat-progress.ts'
import { agentReceiptsPath } from '../../packages/contracts/agent-source.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(7000)
  const html=`<!doctype html><meta charset="utf-8">
    <button onclick="area.dataset.conversationSession='different'">其他会话</button>
    <button onclick="area.dataset.conversationSession='original'">原会话</button>
    <button onclick="row.replaceWith(document.getElementById('template').content.cloneNode(true))">重新渲染</button>
    <button onclick="tip.textContent='${interruptedChat}'">断流</button>
    <main id="area" data-conversation-session="original">
      <div id="row" data-chat-flow-kind="user" data-chat-node-key="13:input-messageevent" data-chat-turn="2">问题</div>
      <div data-chat-flow-kind="assistant-step"><blockquote>执行记录<br>汇总数据 · 已完成<br>执行记录结束</blockquote><p>合计52盒</p><blockquote>普通引文</blockquote></div>
      <div data-chat-flow-kind="assistant-step" id="tip"></div>
      <div data-chat-flow-kind="user" data-chat-node-key="13:input-messagewrong" data-chat-turn="2">其他问题</div>
      <div data-chat-flow-kind="user" data-chat-node-key="13:input-messageevent" data-chat-turn="3">其他轮次</div>
    </main>
    <template id="template"><div id="row" data-chat-flow-kind="steering" data-chat-node-key="13:input-messageevent" data-chat-turn="2">补充</div></template>
    <main data-conversation-session="hidden" hidden>
      <div data-chat-flow-kind="user" data-chat-node-key="13:input-messageevent" data-chat-turn="2">其他会话</div>
    </main>`
  const unexpected:string[]=[]
  page.on('pageerror',error=>unexpected.push(error.message))
  const answer='合成答复<img src="http://external.test">'+'a'.repeat(200)
  const calls:string[]=[]
  const archiveCalls:string[]=[]
  let loggedIn=true,ready=false,finishing=false,archived=false
  await page.route('**/*',async route=>{
    const req=route.request()
    const {origin,pathname,searchParams}=new URL(req.url())
    const json=(data:unknown)=>route.fulfill({json:{code:200,data,message:'已处理'}})
    if(origin==='http://workspace.test') {
      if(pathname==='/api/v1/logout' && req.method()==='POST' && req.headers()['x-csrf-token']==='fixture') {
        loggedIn=false
        return json(null)
      }
      if(req.method()==='GET') {
        if(pathname==='/portal') return route.fulfill({body:portal(),contentType:'text/html; charset=utf-8'})
        if(pathname==='/') return route.fulfill({body:html,contentType:'text/html; charset=utf-8'})
        if(pathname==='/api/v1/session') return json({username:loggedIn?'fixture':null,csrf:'fixture',liveChat:true})
        if(pathname===agentReceiptsPath && req.headers()['x-csrf-token']==='fixture' && loggedIn) {
          const id=searchParams.get('sessionId')
          if(id==='original' && archived) {
            archiveCalls.push(searchParams.toString())
            if(searchParams.size===1) return json(Array.from({length:20},(_,i)=>({
              eventId:'later-'+i,turn:22-i,waiting:false,text:'较新答复',
            })))
            if(searchParams.size===2 && searchParams.get('before')==='3') return json([
              {eventId:'event',turn:2,waiting:false,text:'已保存的答复'},
            ])
          }
          if(id && searchParams.size===1) {
            calls.push(id)
            if(id==='different') return json([])
            if(id==='original' && finishing) { finishing=false;return json([]) }
            if(id==='original') return json([{eventId:'event',turn:2,waiting:!ready,text:ready?answer:'恢复中'}])
          }
        }
      }
    }
    unexpected.push(pathname)
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const frame=page.frameLocator('#workspace')
  const view=frame.locator('[data-agent-receipt]')
  await frame.getByText('恢复中').waitFor()
  await page.reload()
  await frame.getByText('恢复中').waitFor()
  assert.equal(await view.count(),1)
  assert.equal(await frame.locator('#row [data-agent-receipt]').count(),1)
  ready=true
  await frame.getByText(/合成答复/u).waitFor()
  assert.equal(await view.textContent(),answer)
  assert.equal(await frame.locator('img').count(),0)
  await page.setViewportSize({width:390,height:844})
  await frame.getByRole('button',{name:'查看执行记录'}).click()
  assert.equal(await frame.getByText(/汇总数据/u).isVisible(),true)
  await frame.getByRole('button',{name:'收起执行记录'}).click()
  assert.equal(await frame.getByText(/汇总数据/u).isVisible(),false)
  assert.equal(await frame.getByText('普通引文').isVisible(),true)
  assert.equal(await frame.getByText('合计52盒').isVisible(),true)
  assert.equal(await view.evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  await frame.getByRole('button',{name:'重新渲染'}).click()
  await frame.locator('[data-chat-flow-kind="steering"] [data-agent-receipt]').waitFor()
  assert.equal(await view.count(),1)
  const clicked=page.waitForResponse(r=>r.url().endsWith('?sessionId=different'))
  await frame.getByRole('button',{name:'其他会话'}).click()
  await clicked
  assert.equal(await view.count(),0)
  await frame.getByRole('button',{name:'原会话'}).click()
  await view.waitFor()
  assert.equal(await view.textContent(),answer)
  finishing=true
  const resumed=page.waitForResponse(r=>r.url().endsWith('?sessionId=original'))
  await frame.getByRole('button',{name:'断流'}).click()
  await resumed
  await view.waitFor({state:'detached'})
  await view.waitFor()
  assert.equal(await view.count(),1)
  archived=true
  for(let i=0;i<2;i++) {
    await page.reload()
    await frame.getByText('已保存的答复').waitFor()
    assert.equal(await view.count(),1)
    assert.equal(await frame.locator('#row [data-agent-receipt]').textContent(),'已保存的答复')
  }
  assert.deepEqual(archiveCalls,['sessionId=original','sessionId=original&before=3',
    'sessionId=original','sessionId=original&before=3'])
  await page.locator('#logout').click()
  await page.locator('#gate').waitFor()
  assert.equal(await page.locator('#workspace').count(),0)
  assert.deepEqual(calls,['original','original','original','different','original','original','original'])
  assert.deepEqual(unexpected,[])
  console.log('原会话恢复视图通过桌面和移动端、轮次归属、转义、断流重查、历史翻页、重开去重、切换与退出测试')
} finally {
  await browser.close()
}
