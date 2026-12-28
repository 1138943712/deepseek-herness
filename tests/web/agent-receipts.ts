/** 模拟重载后的 Harness 视图，所有响应在浏览器中拦截，不连接现有实例或服务商。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { inlineReceipt } from '../../apps/gateway/agent-display.ts'
import { portal } from '../../apps/gateway/portal.ts'
import { interruptedChat, progressText, type ChatProgress, type TaskOperation } from '../../packages/contracts/chat-progress.ts'
import { RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'
import { agentReceiptsPath } from '../../packages/contracts/agent-source.ts'

const task=(operationCode:TaskOperation,phaseCode:10|20|30):ChatProgress=>({kindCode:50,operationCode,phaseCode})
const planning=[task(250,20),task(190,10),task(200,10)]
const analysis=[task(140,10),task(140,20),task(150,10),task(160,10),task(170,10),task(150,10),
  task(160,20),task(150,20),task(170,20),task(150,20),task(180,10),task(180,20)]
const ref={eventId:'event',turn:2,marker:'private'}
const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(7000)
  const html=`<!doctype html><meta charset="utf-8">
    <button onclick="area.dataset.conversationSession='different'">其他会话</button>
    <button onclick="area.dataset.conversationSession='original'">原会话</button>
    <button onclick="row.replaceWith(document.getElementById('template').content.cloneNode(true))">重新渲染</button>
    <button onclick="team.querySelector('blockquote').textContent='执行记录 汇总数据 · 已完成 执行记录结束'">替换执行记录</button>
    <button onclick="tip.textContent='${interruptedChat}'">断流</button>
    <main id="area" data-conversation-session="original">
      <div id="row" data-chat-flow-kind="user" data-chat-node-key="13:input-messageevent" data-chat-turn="2">问题</div>
      <div data-chat-flow-kind="assistant-step"><blockquote>执行记录<br>汇总数据 · 已完成<br>执行记录结束</blockquote><p>合计52盒</p><blockquote>普通引文</blockquote></div>
      <div data-chat-flow-kind="assistant-step" id="team"><blockquote>执行记录<br>${analysis.map(progressText).join('<br>')}<br>执行记录结束</blockquote><p>清单整理完毕</p></div>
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
  const stops:unknown[]=[]
  let release=Promise.withResolvers<void>()
  let stopped=false
  let readFault:503|403|401|undefined
  let failedReads=0
  let loggedIn=true,ready=false,finishing=false,archived=false,collaboration=false
  await page.route('**/*',async route=>{
    const req=route.request()
    const {origin,pathname,searchParams}=new URL(req.url())
    const json=(data:unknown)=>route.fulfill({json:{code:200,data,message:'已处理'}})
    if(origin==='http://workspace.test') {
      if(pathname===agentReceiptsPath+'/stop' && req.method()==='POST' && !searchParams.size && loggedIn &&
        req.headers()['x-csrf-token']==='fixture' && req.headers()['content-type']==='application/json') {
        stops.push(req.postDataJSON())
        if(stops.length===1) return route.abort('connectionfailed')
        await release.promise
        stopped=true
        return json(null)
      }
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
          if(id==='original' && readFault) {
            failedReads++
            if(readFault===503 && failedReads===2) return route.abort('connectionfailed')
            if(readFault===401) loggedIn=false
            return route.fulfill({status:readFault,contentType:'text/plain',body:'fixture'})
          }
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
            if(id==='original' && collaboration) return json([inlineReceipt(ref,ready?
              {statusCode:RecoveryStatus.Completed,reply:'方案已整理，引用【数据分析】。',
                progress:[...planning,task(200,20),task(190,20),task(210,10),task(210,20),task(260,10),task(260,20),task(280,20)]}:
              {statusCode:RecoveryStatus.Working,reply:'',progress:planning})])
            if(id==='original' && stopped) return json([{eventId:'event',turn:2,waiting:false,text:'任务已停止\n\n本轮已取消。'}])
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
  const stop=frame.getByRole('button',{name:'停止任务'})
  await frame.getByText('恢复中').waitFor()
  assert.equal(await stop.count(),1)
  await page.reload()
  await frame.getByText('恢复中').waitFor()
  assert.equal(await view.count(),1)
  assert.equal(await frame.locator('#row [data-agent-receipt]').count(),1)
  ready=true
  await frame.getByText(/合成答复/u).waitFor()
  assert.equal(await stop.count(),0)
  assert.equal(await view.textContent(),answer)
  assert.equal(await frame.locator('img').count(),0)
  await page.setViewportSize({width:390,height:844})
  await frame.getByRole('button',{name:'查看执行记录',exact:true}).click()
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
  assert.equal(await stop.count(),0)
  assert.deepEqual(calls,['original','original','original','different','original','original','original'])
  assert.deepEqual(stops,[])

  // 同一角色参与多个任务时只在摘要中去重。恢复记录的角色只来自进度，答复中的引文不参与。
  archived=false
  collaboration=true
  ready=false
  await page.setViewportSize({width:1280,height:800})
  await page.reload()
  await stop.waitFor()
  assert.match(await view.innerText(),/【方案起草】.*进行中.*【风险评估】.*进行中/su)
  ready=true
  const summary=view.locator('summary')
  await summary.waitFor()
  assert.equal(await summary.innerText(),'已恢复原任务 · 执行记录 · 方案起草、风险评估、综合答复、答案校验')
  assert.match(await view.textContent()??'',/本轮任务约束.*答案校验.*已按约束修正/su)
  assert.equal(await stop.count(),0)
  assert.doesNotMatch(await view.textContent()??'',/private/u)
  const team=frame.locator('#team')
  const toggle=team.getByRole('button',{name:'查看执行记录 · 协作调度、数据分析、清单核查、报表整理、独立复核',exact:true})
  for(const viewport of [{width:1280,height:800},{width:390,height:844}]) {
    await page.setViewportSize(viewport)
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-expanded'),'false')
    assert.equal(await team.locator('blockquote').isVisible(),false)
    assert.match(await view.innerText(),/方案已整理/u)
    assert.doesNotMatch(await view.innerText(),/【风险评估】/u)
    for(const item of [view,team,toggle]) assert.ok(await item.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await toggle.press('Enter')
    assert.equal((await team.innerText()).match(/【数据分析】.*进行中/gu)?.length,2)
    assert.match(await team.innerText(),/【独立复核】核对各项结果 · 已完成/u)
    await summary.press('Enter')
    assert.match(await view.innerText(),/【风险评估】.*已完成.*【综合答复】.*已完成/su)
    for(const item of [view,team]) assert.ok(await item.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await team.getByRole('button',{name:'收起执行记录'}).click()
    await summary.click()
  }
  // 宿主复用同一元素显示另一组记录后清除旧角色。
  await frame.getByRole('button',{name:'替换执行记录'}).click()
  await team.getByRole('button',{name:'查看执行记录',exact:true}).waitFor()
  assert.equal(await toggle.count(),0)
  collaboration=false

  // 丢包后只读核对，不自动重复写。用户再次点击后即使宿主替换行，按钮仍应保持禁用。
  ready=false
  await page.reload()
  await stop.waitFor()
  await stop.press('Enter')
  await frame.getByText(/停止请求未确认/u).waitFor()
  const payload={sessionId:'original',eventId:'event',turn:2}
  assert.deepEqual(stops,[payload])
  const sent=page.waitForRequest(r=>r.url().endsWith('/stop'))
  await stop.click()
  await sent
  const stopping=frame.getByRole('button',{name:'正在停止…'})
  assert.ok(await stopping.isDisabled())
  await frame.getByRole('button',{name:'重新渲染'}).click()
  await frame.locator('[data-chat-flow-kind="steering"] [data-agent-receipt]').waitFor()
  assert.ok(await stopping.isDisabled())
  release.resolve()
  await frame.getByText(/本轮已取消/u).waitFor()
  assert.equal(await stop.count(),0)
  assert.deepEqual(stops,[payload,payload])

  // 旧会话的停止结果到达时不得写到新会话中。
  stopped=false
  release=Promise.withResolvers<void>()
  await page.reload()
  await stop.click()
  await stopping.waitFor()
  await frame.getByRole('button',{name:'其他会话'}).click()
  await view.waitFor({state:'detached'})
  const acknowledged=page.waitForResponse(r=>r.url().endsWith('/stop'))
  release.resolve()
  await acknowledged
  assert.equal(await view.count(),0)
  await frame.getByRole('button',{name:'原会话'}).click()
  await frame.getByText(/本轮已取消/u).waitFor()
  assert.deepEqual(stops,[payload,payload,payload])

  // 原单查询遇到 503、断网和再次 503。保留原状态，重新查询只发 GET。
  stopped=false
  ready=false
  await page.reload()
  await stop.waitFor()
  readFault=503
  const recheck=frame.getByRole('button',{name:'重新查询'})
  const verifiedAt=frame.locator('[data-agent-check] time')
  await frame.getByText(/暂时无法更新/u).waitFor()
  const timestamp=await verifiedAt.getAttribute('datetime')
  assert.ok(!Number.isNaN(Date.parse(timestamp??'')))
  assert.ok(await stop.isVisible())
  await frame.getByText(/自动查询已暂停/u).waitFor()
  assert.equal(failedReads,3)
  assert.ok(await stop.isVisible())
  assert.match(await view.innerText(),/恢复中/u)
  assert.equal(await verifiedAt.getAttribute('datetime'),timestamp)
  assert.ok((await verifiedAt.innerText()).trim())
  readFault=undefined
  ready=true
  const checked=page.waitForRequest(req=>req.url().endsWith('?sessionId=original') && req.method()==='GET')
  await recheck.press('Enter')
  await checked
  await frame.getByText(/合成答复/u).waitFor()
  assert.equal(await recheck.count(),0)
  assert.equal(await stop.count(),0)
  assert.equal(stops.length,3)

  // 当前会话切走，或返回缺少 JSON 错误体的无权响应时，也必须清空旧回执。
  for(const code of [403,401] as const) {
    readFault=undefined
    await page.reload()
    await view.waitFor()
    readFault=code
    await frame.getByRole('button',{name:'断流'}).click()
    if(code===403) {
      await view.waitFor({state:'detached'})
      assert.equal(await frame.locator('[data-agent-check]').count(),0)
      await frame.getByRole('button',{name:'其他会话'}).click()
      assert.equal(await view.count(),0)
    } else {
      await page.locator('#gate').waitFor()
      assert.equal(await page.locator('#workspace').count(),0)
    }
  }
  readFault=undefined
  loggedIn=true
  await page.reload()
  await view.waitFor()
  await page.locator('#logout').click()
  await page.locator('#gate').waitFor()
  assert.equal(await page.locator('#workspace').count(),0)
  assert.deepEqual(unexpected,[])
  console.log('原会话恢复视图通过桌面和移动端、协作分工与进度回放、历史翻页、连续断网保留核实时间、手动只读重查、401/403 清屏、停止任务与迟到回执、切换与退出测试')
} finally {
  await browser.close()
}
