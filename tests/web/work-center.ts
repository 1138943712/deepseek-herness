import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { portal } from '../../apps/gateway/portal.ts'
import { progressText } from '../../packages/contracts/chat-progress.ts'
import { centerPath,centerQuery,isTimeline,type RunSummary } from '../../packages/contracts/work-center.ts'
import { isLesson,isWork,isWorkPage,lessonOptions,type Lesson,type Work } from '../../packages/contracts/work-records.ts'

// 独立浏览器上下文。页面和全部请求均在本进程内响应，不连接本机门户、数据库或模型。
const origin='https://workspace.invalid'
const [userA,userB]=['synthetic-a','synthetic-b']
const password=randomUUID()
const now='2026-12-29T12:30:00+08:00'
const rootId=randomUUID(),latestId=randomUUID()
const cursor='a'.repeat(64)
const first:Work={id:rootId,rootId,parentId:null,versionNo:1,title:'甲的春游方案',createdAt:now,
  question:'请拟定春游方案，预算 500 元',brief:'春游预算 500 元',answer:'甲版初稿，预算 500 元'}
const latest:Work={...first,id:latestId,parentId:rootId,versionNo:2,title:'甲的修订版',question:'预算改成 463 元',
  brief:'春游预算 463 元',answer:'甲版终稿，预算 463 元。\n<img src=x> '+('DETAIL'.repeat(40))}
const task:RunSummary={stageCode:40,resumed:true,workId:latestId,startedAt:now,
  operations:[
    progressText({kindCode:50,operationCode:370,phaseCode:20,groupNo:1,titleCode:20,after:[]}),
    progressText({kindCode:50,operationCode:370,phaseCode:20,groupNo:2,titleCode:30,after:[1]}),
    progressText({kindCode:50,operationCode:390,phaseCode:20}),
    progressText({kindCode:50,operationCode:270,phaseCode:20}),
  ],
  calls:[34,26,26,26,28,30].map((template,i)=>({step:i+1,template,status:i===2?30:20,estimate:i?'0.0000500000':null,cost:i?null:'0.000000'})),
  steps:[{step:1,kind:160,tool:null,reason:null,ms:17},{step:2,kind:120,tool:null,reason:null,ms:null},{step:3,kind:90,tool:null,reason:null,ms:11},
    {step:6,kind:270,tool:null,reason:null,ms:null}]}
const empty:RunSummary={stageCode:40,resumed:false,workId:null,startedAt:now,calls:[],steps:[],operations:[]}
const stopped:RunSummary={...empty,stageCode:60,steps:[{step:1,kind:70,tool:null,reason:null,ms:132}],
  calls:[{step:1,template:34,status:30,estimate:null,cost:null}]}

const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',serviceWorkers:'block'})
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(text:string) {Object.assign(window,{copiedForTest:text})},
  }}))
  const page=await context.newPage()
  page.setDefaultTimeout(5000)
  const errors:string[]=[],writes:string[]=[]
  let employee:string|null=null
  let lessons:Lesson[]=[]
  let projects=[latest,first]
  let conflict=false,delay=false
  let clarify=false,interactive=false,controlState:10|20|30=10,versionNo=1
  let mixedReads=0
  const commands:number[]=[]
  const pending=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const token=()=>employee??'anonymous'
  page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    const path=url.pathname,method=req.method()
    const ok=(data:unknown)=>route.fulfill({json:{code:200,data,message:'成功'}})
    try {
      assert.equal(url.origin,origin)
      if(method==='GET' && path==='/portal') return route.fulfill({contentType:'text/html',body:portal(),headers:{
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
      }})
      if(method==='GET' && path==='/api/v1/session') return ok({username:employee,csrf:token(),liveChat:false})
      if(method==='GET' && path==='/') return route.fulfill({contentType:'text/html',body:'<p>模拟会话</p>'})
      assert.equal(req.headers()['x-csrf-token'],token())
      if(method==='POST' && path==='/api/v1/login') {
        assert.deepEqual(req.postDataJSON(),{username:userA,password})
        employee=userA
        return ok(null)
      }
      if(method==='POST' && path==='/api/v1/logout') {employee=null;return ok(null)}
      assert.ok(employee && path.startsWith(centerPath+'/'))
      const query=centerQuery(method,url,method==='POST'?req.postDataJSON():undefined)
      assert.ok(query,method+' '+path)
      if(query.kind==='timeline') {
        assert.equal(query.monitor,true)
        if(interactive) {
          const item:RunSummary={...empty,stageCode:controlState===30?10:20,
            calls:[{step:1,template:34,status:20,estimate:'0.0100000000',cost:'0.000000'},
              {step:2,template:26,status:20,estimate:'0.0000000001',cost:'0.000000'}],
            steps:[{step:2,kind:10,tool:50,reason:null,ms:2}],
            monitor:{groups:[
              {groupNo:1,titleCode:20,after:[],phaseCode:20},
              {groupNo:2,titleCode:30,after:[1],phaseCode:null},
            ],control:{id:cursor,versionNo,stateCode:controlState,canPause:controlState===10,
              canAmend:controlState===30,canChangePeople:controlState===30,...controlState===30?{revisionCost:{minimum:9,limit:10}}:{},until:'2026-12-31T00:00:00.000Z'}}}
          if(clarify && item.monitor?.control) {
            item.monitor.control={id:cursor,versionNo,stateCode:30,canPause:false,canAmend:false,waitCode:490,until:'2026-12-31T00:00:00.000Z'}
            item.stageCode=10
            item.steps=[]
            item.monitor.groups=[]
            item.calls=[]
          }
          // 同一页首项仍在执行、次项等补充，刷新时一并插入新任务。
          const live:RunSummary={...empty,stageCode:20,monitor:{groups:[],control:{
            id:'b'.repeat(64),versionNo:1,stateCode:10,canPause:false,canAmend:false,until:'2026-12-31T00:00:00.000Z'}}}
          if(clarify && ++mixedReads===3 && item.monitor?.control) item.monitor.control.versionNo=++versionNo
          const list=!clarify?[item]:mixedReads===1?[live,item]:mixedReads===2?[live,task,item]:[empty,task,item]
          const result={list,nextCursor:null,hasMore:false}
          assert.ok(isTimeline(result))
          if(controlState===20) controlState=30
          return ok(result)
        }
        assert.ok(!query.cursor || query.cursor===cursor)
        const more=employee===userA && !query.cursor
        const list=more?[task,...Array.from({length:19},()=>empty)]:employee===userA?[stopped]:[]
        const result={list,hasMore:more,nextCursor:more?cursor:null}
        assert.ok(isTimeline(result))
        return ok(result)
      }
      if(query.kind==='control') {
        assert.ok(interactive)
        assert.equal(query.id,cursor)
        assert.equal(query.versionNo,versionNo++)
        commands.push(query.actionCode)
        if(query.actionCode===10) controlState=20
        if(query.actionCode===20) {
          if(clarify) {
            assert.deepEqual(query.answer,{people:30,amount:'555.10'})
            clarify=false
          } else assert.equal(query.amendment,'人数改成18人，预算不变')
          controlState=10
        }
        if(query.actionCode===30) interactive=false
        return ok(null)
      }
      if(query.kind==='versions') {
        const rows=employee===userA?projects:[]
        const list=rows.slice(query.page-1,query.page).map(({id,rootId,parentId,title,versionNo,createdAt})=>
          ({id,rootId,parentId,title,versionNo,createdAt}))
        const result={list,pageNum:query.page,pageSize:1,total:rows.length}
        assert.ok(isWorkPage(result))
        return ok(result)
      }
      if(query.kind==='lessons') {
        assert.ok(lessons.every(isLesson))
        return ok(employee===userA?lessons:[])
      }
      assert.equal(employee,userA)
      if(query.kind==='work') {
        const work=projects.find(item=>item.id===query.id)
        assert.ok(isWork(work))
        if(delay) {
          pending.resolve()
          await release.promise
          // 切换身份后请求已被旧会话中止。即便旧响应到达也不得重建旧卡片。
          await ok(work).catch(()=>{assert.notEqual(employee,userA)})
          return
        }
        return ok(work)
      }
      if(query.kind==='feedback') {
        assert.equal(query.id,latest.id)
        assert.equal(query.content,lessonOptions[1])
        writes.push(query.kind)
        const lesson={id:randomUUID(),workId:query.id,content:query.content,statusCode:10,versionNo:1,changedAt:now}
        lessons=[lesson]
        return ok(lesson)
      }
      if(query.kind==='change') {
        const item=lessons[0]
        assert.equal(query.id,item.id)
        assert.equal(query.versionNo,item.versionNo)
        writes.push(query.action)
        if(conflict) {
          conflict=false
          return route.fulfill({status:409,json:{code:40902,data:null,message:'版本已变化'}})
        }
        if(query.action==='delete') {lessons=[];return ok(null)}
        const statusCode=query.action==='enable'?20:query.action==='disable'?30:10
        lessons=[{...item,statusCode,content:query.content??item.content,versionNo:item.versionNo+1}]
        return ok(lessons[0])
      }
      assert.equal(query.id,rootId)
      writes.push('remove')
      projects=[]
      return ok(null)
    } catch(error) {
      errors.push(error instanceof Error?error.message:'未知请求错误')
      await route.abort()
    }
  })

  const panel=page.locator('#workPanel'),content=page.locator('#workContent')
  const select=panel.getByLabel('写作建议')
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const expectText=async(pattern:string|RegExp)=>content.filter({hasText:pattern}).waitFor()
  const open=async()=>page.locator('#workOpen').click()
  const width=async()=>{
    const overflow=await page.locator('#desk>header,#workPanel,#workContent,#workContent article,#workContent pre,#workPanel nav')
      .evaluateAll(nodes=>nodes.filter(node=>node.scrollWidth>node.clientWidth+1)
        .map(node=>[node.id||node.tagName,node.scrollWidth,node.clientWidth]))
    assert.deepEqual(overflow,[])
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await page.goto(origin+'/portal')
  await page.locator('#gate').waitFor()
  assert.equal(await page.locator('#workOpen').isVisible(),false)
  await page.locator('#username').fill(userA)
  await page.locator('#password').fill(password)
  await page.locator('#login').click()
  await page.locator('#identity').filter({hasText:userA}).waitFor()
  await open()
  await expectText('动态规划 · 6 次模型请求')
  assert.equal(await button('执行记录').getAttribute('aria-current'),'true')
  const card=content.locator('article').first()
  await card.locator('summary').click()
  const details=await card.innerText()
  assert.match(details,/重试后已交付 · 已续跑/u)
  assert.match(details,/仅重试失败项/u)
  assert.match(details,/服务不可用，费用待核实/u)
  assert.equal(await card.locator('.warn').count(),0)
  assert.match(details,/分工 2 · 流程安排 · 依赖分工 1/u)
  assert.match(details,/模型完成 · 17 毫秒/u)
  assert.match(details,/估价 未知 · 实扣 0\.000000/u)
  assert.match(details,/估价 0\.0000500000 · 实扣 未知/u)
  await width()
  interactive=true
  await button('刷新').click()
  await expectText(/工具调用 1 次 · 合计估价 0\.0100000001 · 合计实扣 0/u)
  assert.equal(await card.getByRole('listitem').count(),2)
  await expectText(/依赖分工 1/u)
  await button('暂停执行').click()
  await expectText('暂停中')
  await expectText('已暂停')
  await page.setViewportSize({width:320,height:700})
  await expectText(/至少需要 9 步，本任务上限 10 步/u)
  await panel.getByLabel('继续方式').selectOption('people')
  await button('补充并继续').click()
  await panel.getByText(/请填写 1 至 99999/u).waitFor()
  assert.deepEqual(commands,[10])
  await panel.getByLabel('新人数').fill('18')
  await width()
  await button('补充并继续').click()
  await button('暂停执行').waitFor()
  clarify=true
  await button('刷新').click()
  await expectText('等待补充信息')
  await panel.getByLabel('参与人数').fill('30')
  const waiting=content.locator('article').filter({hasText:'等待补充信息'})
  await waiting.locator('summary').click()
  const amountInput=panel.getByLabel('总预算（元）')
  await amountInput.fill('555.101')
  await amountInput.press('ArrowLeft')
  await expectText('重试后已交付')
  assert.equal(await waiting.locator('details[open]').count(),1)
  assert.equal(await panel.getByLabel('参与人数').inputValue(),'30')
  assert.equal(await amountInput.inputValue(),'555.101')
  assert.deepEqual(await amountInput.evaluate(input=>[document.activeElement===input,(input as HTMLInputElement).selectionStart]),[true,6])
  assert.equal(mixedReads,2)
  // 另一窗口改变控制版本后，不得沿用上一个版本的输入，也不得自动提交。
  await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('[aria-label="参与人数"]')?.value==='')
  assert.equal(await amountInput.inputValue(),'')
  assert.equal(mixedReads,3)
  assert.deepEqual(commands,[10,20])
  await panel.getByLabel('参与人数').fill('30')
  await amountInput.fill('555.101')
  await button('补齐并继续').click()
  await panel.getByText(/总预算请填写/u).waitFor()
  assert.deepEqual(commands,[10,20])
  await width()
  await panel.getByLabel('总预算（元）').fill('555.10')
  await button('补齐并继续').click()
  await button('暂停执行').waitFor()
  page.once('dialog',dialog=>void dialog.accept())
  await button('取消任务').click()
  await expectText('动态规划 · 6 次模型请求')
  assert.deepEqual(commands,[10,20,20,30])
  await page.setViewportSize({width:1280,height:900})
  await button('下一页').click()
  await expectText('超时')
  await card.locator('summary').click()
  assert.match(await card.innerText(),/结果未确认，系统不会自动重发/u)
  await button('上一页').click()
  await button('查看成稿').click()
  await expectText('甲版终稿')
  await button('复制跨会话续作指令').click()
  assert.equal(await page.evaluate(()=>Reflect.get(window,'copiedForTest')),'续作项目 '+latestId+'，人数改为18人，其他不变')
  assert.deepEqual(writes,[])
  assert.equal(await content.locator('pre').innerText(),latest.answer)
  assert.equal(await content.locator('img').count(),0)
  await button('查看来源版本').click()
  await expectText('甲版初稿')
  await button('返回版本列表').click()
  await expectText('甲的修订版')
  await button('下一页').click()
  await expectText('第 2 页')
  await button('上一页').click()
  await expectText('甲的修订版')
  await button('查看成稿').click()
  await expectText('甲版终稿')
  await page.setViewportSize({width:390,height:820})
  await width()
  await select.selectOption({label:lessonOptions[1]})
  await button('保存为待确认经验').click()
  const state=async(name:string)=>content.locator('.tag').filter({hasText:name}).waitFor()
  await state('待确认')
  await button('确认启用').click()
  await state('生效')
  await button('停用').click()
  await state('停用')
  await select.selectOption({label:lessonOptions[2]})
  await button('保存修改').click()
  await state('待确认')
  assert.equal(await select.inputValue(),lessonOptions[2])
  await width()
  conflict=true
  await button('确认启用').click()
  await page.locator('#workNotice').filter({hasText:'未能确认'}).waitFor()
  await button('刷新').click()
  await state('待确认')
  await button('查看来源').click()
  await expectText('甲版终稿')
  page.once('dialog',dialog=>void dialog.dismiss())
  await button('删除整个项目').click()
  assert.equal(projects.length,2)
  await button('写作经验').click()
  await state('待确认')
  page.once('dialog',dialog=>void dialog.accept())
  await button('删除').click()
  await expectText('暂无经验')
  assert.deepEqual(writes,['feedback','enable','disable','edit','enable','delete'])
  await button('方案版本').click()
  await button('查看成稿').click()
  await expectText('甲版终稿')
  await page.setViewportSize({width:320,height:640})
  await width()

  async function switchIdentity(name:string) {
    employee=name
    await page.evaluate(()=>{
      const channel=new BroadcastChannel('dsh-portal')
      channel.postMessage('login')
      channel.close()
    })
    await page.locator('#identity').filter({hasText:name}).waitFor({state:'visible'})
    await page.locator('#desk').waitFor()
    assert.equal(await panel.isVisible(),false)
    assert.equal(await content.textContent(),'')
  }
  await switchIdentity(userB)
  await open()
  await expectText('暂无任务')
  await button('方案版本').click()
  await expectText('暂无版本')
  assert.doesNotMatch(await panel.innerText(),/甲版|463|春游/u)
  await switchIdentity(userA)
  await open()
  delay=true
  await button('查看成稿').click()
  const timeout=setTimeout(()=>pending.reject(Error('迟到响应模拟未能启动')),5000)
  try {await pending.promise} finally {clearTimeout(timeout)}
  await switchIdentity(userB)
  release.resolve()
  await open()
  await expectText('暂无任务')
  assert.doesNotMatch(await panel.textContent()??'',/甲版|463|春游/u)
  await switchIdentity(userA)
  delay=false
  await open()
  await button('查看成稿').click()
  await expectText('甲版终稿')
  page.once('dialog',dialog=>void dialog.accept())
  await button('删除整个项目').click()
  await expectText('暂无版本')
  assert.equal(projects.length,0)
  assert.deepEqual(writes,['feedback','enable','disable','edit','enable','delete','remove'])
  await button('关闭任务中心').click()
  await page.locator('#logout').click()
  await page.locator('#gate').waitFor()
  assert.equal(await content.textContent(),'')
  assert.deepEqual(errors,[])
  console.info('PASS Chrome 任务中心。多任务实时交付、输入焦点与版本失效、分工进度、暂停续作与取消、金额精度、指令复制、版本、经验、窄屏、换账号和迟到响应均通过。')
} finally {await browser.close()}
