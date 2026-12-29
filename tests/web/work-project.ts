import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { portal } from '../../apps/gateway/portal.ts'
import { projectSelection } from '../../apps/gateway/project-edit.ts'
import { centerQuery } from '../../packages/contracts/work-center.ts'
import { isWorkPage, lessonOptions, type Work } from '../../packages/contracts/work-records.ts'

// 所有请求都在合成浏览器上下文内拦截。真实门户、剪贴事件和文件下载，无外网、数据库或模型。
const host='https://project.invalid'
const [rootId,secondId,latestId,otherId]=[randomUUID(),randomUUID(),randomUUID(),randomUUID()]
const createdAt='2026-12-27T08:00:00+08:00'
const first:Work={id:rootId,rootId,parentId:null,versionNo:1,createdAt,title:'冬季展览',brief:'策划冬季展览',
  question:'策划冬季展览',answer:'初版安排，西门集合。'}
const second:Work={...first,id:secondId,parentId:rootId,versionNo:2,title:'冬季展览修订',question:'调整地点',
  brief:first.brief+'。项目资料:室内面积充足，其余内容保持不变。项目决策:使用西门，其余内容保持不变',
  answer:'修订安排，西门集合。'}
const latest:Work={...first,id:latestId,parentId:secondId,versionNo:3,title:'冬季展览定稿',question:'补充待办',
  brief:second.brief+'。项目约束:工作日举办，其余内容保持不变。项目待办:核实签到处，其余内容保持不变。已完成待办:确定场地，其余内容保持不变',
  answer:'最终安排，西门集合。\n<img src=x>'+('详情'.repeat(90))}
const other:Work={...first,id:otherId,rootId:otherId,title:'另一份计划',answer:'不应展示此稿'}
const works=[latest,other,second,first]
const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:930},serviceWorkers:'block'})
  const errors:string[]=[],reads:string[]=[]
  let employee='alpha',wrong=false,delay=false,changed=false
  const pending=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),lessonsReady=Promise.withResolvers<void>()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.route('**/*',async route=>{
    try {
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      const ok=(data:unknown)=>route.fulfill({json:{code:200,data,message:'ok'}})
      assert.equal(url.origin,host)
      assert.equal(req.method(),'GET')
      if(path==='/portal') return route.fulfill({contentType:'text/html',body:portal(),headers:{
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
      }})
      if(path==='/api/v1/session') return ok({username:employee,csrf:employee,liveChat:false})
      if(path==='/') return route.fulfill({contentType:'text/html',body:`
        <div data-composer-card><div data-composer-input contenteditable="true"></div></div>
        <button id="ref">参考图</button>
        <script>
          const editor=document.querySelector('[data-composer-input]')
          editor.onpaste=e=>{e.preventDefault();editor.textContent=e.clipboardData.getData('text/plain')}
          document.getElementById('ref').onclick=()=>{
            const old=document.querySelector('[data-image-ref]')
            if(old) old.remove()
            else {const item=document.createElement('span');item.dataset.imageRef='1';editor.parentElement.append(item)}
          }
        </script>`})
      assert.equal(req.headers()['x-csrf-token'],employee)
      const query=centerQuery(req.method(),url)
      assert.ok(query,path)
      if(query.kind==='timeline') return ok({list:[],nextCursor:null,hasMore:false})
      if(query.kind==='versions') {
        const rows=employee==='alpha'?works:[]
        const start=(query.page-1)*2
        const list=rows.slice(start,start+2).map(({id,parentId,rootId,versionNo,title,createdAt})=>
          ({id,parentId,rootId,versionNo,title,createdAt}))
        const result={list,total:rows.length,pageSize:2,pageNum:query.page}
        assert.ok(isWorkPage(result))
        if(changed && query.page>1) result.total++
        return ok(result)
      }
      assert.equal(employee,'alpha')
      if(query.kind==='lessons' && delay) lessonsReady.resolve()
      if(query.kind==='lessons') return ok([first,other].map((w,i)=>({
        id:randomUUID(),workId:w.id,versionNo:1,content:lessonOptions[i],statusCode:20,changedAt:createdAt,
      })))
      assert.equal(query.kind,'work')
      const work=works.find(v=>v.id===query.id)
      assert.ok(work)
      reads.push(work.id)
      if(delay) {pending.resolve();await release.promise}
      return ok(wrong?other:work)
    } catch(error) {
      errors.push(String(error))
      await route.abort()
    }
  })
  await page.goto(host+'/portal')
  const panel=page.locator('#workPanel'),content=page.locator('#workContent')
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const expectText=async(text:string|RegExp)=>content.filter({hasText:text}).waitFor()
  const frame=page.frameLocator('#workspace')
  const editor=frame.locator('[data-composer-input]')
  const close=async()=>button('关闭任务中心').click()
  const list=async()=>{await page.locator('#projectOpen').click();await expectText(/已归集 2 \/ 4/u)}
  const choose=async()=>button('打开项目').first().click()
  const open=async()=>{await list();await choose();await expectText('最终安排')}
  const command=async(instruction:string,id=latestId)=>{
    const text='续作项目 '+id+'，'+instruction
    await editor.filter({hasText:text}).waitFor()
    assert.equal(await editor.innerText(),text)
    assert.ok(projectSelection(text),'前端指令应被网关接受')
    await panel.waitFor({state:'hidden'})
    await editor.fill('')
  }
  const width=async()=>{
    const overflow=await page.locator('#desk>header,#workPanel,#workContent,#workContent article,#workContent pre,#workPanel nav,.project .section')
      .evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.id||n.nodeName,n.scrollWidth,n.clientWidth]))
    assert.deepEqual(overflow,[])
  }
  await page.locator('#workOpen').click()
  await button('项目中心').click()
  await expectText('冬季展览定稿')
  await button('加载更多项目').click()
  await expectText('冬季展览')
  await button('加载更多项目').waitFor({state:'hidden'})
  assert.equal(await button('打开项目').count(),2)
  assert.equal(reads.length,0)
  await choose()
  await expectText('最终安排')
  assert.deepEqual([...reads],[latestId])
  for(const text of ['项目目标','室内面积充足','使用西门','工作日举办','核实签到处','已完成待办','确定场地','项目记忆',lessonOptions[0]])
    assert.ok((await content.innerText()).includes(text),text)
  assert.ok(!(await content.innerText()).includes(lessonOptions[1]))
  assert.equal(await content.locator('img').count(),0)
  assert.equal(await button('标记完成').count(),1)
  assert.equal(await content.getByLabel('查看版本').locator('option').count(),3)
  await button('对比成稿').click()
  await expectText('第 2 版 → 第 3 版')
  await content.getByLabel('对比版本').selectOption(rootId)
  assert.equal(await content.locator('.compare').isVisible(),false)
  await button('对比成稿').click()
  await expectText('第 1 版 → 第 3 版')
  await width()
  const onDownload=page.waitForEvent('download')
  await button('下载成稿').click()
  const download=await onDownload
  assert.equal(download.suggestedFilename(),'项目成稿-第3版.txt')
  assert.equal(await readFile(await download.path(),'utf8'),latest.answer)
  await page.setViewportSize({width:320,height:660})
  await width()
  await button('恢复第1版').click()
  await command('恢复到第1版')
  await open()
  await button('标记完成').click()
  await command('完成待办：核实签到处')
  await open()
  await content.getByLabel('查看版本').selectOption(secondId)
  await expectText('修订安排')
  assert.doesNotMatch(await content.innerText(),/工作日举办|核实签到处/u)
  await button('继续该项目').click()
  await command('继续该项目',secondId)
  await open()
  await content.getByLabel('续作内容').fill('继续昨天的任务')
  await button('填入聊天草稿').click()
  await command('继续昨天的任务')
  await open()
  await content.getByLabel('续作方式').selectOption('项目资料')
  await content.getByLabel('续作内容').fill('https://example.invalid')
  await button('填入聊天草稿').click()
  assert.match(await page.locator('#workNotice').innerText(),/2 至 100/u)
  await content.getByLabel('续作内容').fill('会场有茶水')
  await button('填入聊天草稿').click()
  await command('项目资料：会场有茶水')
  await editor.fill('保留原稿')
  await open()
  await button('继续该项目').click()
  assert.match(await page.locator('#workNotice').innerText(),/清空已有/u)
  assert.equal(await editor.innerText(),'保留原稿')
  await close()
  await editor.fill('')
  await frame.locator('#ref').click()
  await open()
  await button('继续该项目').click()
  assert.match(await page.locator('#workNotice').innerText(),/参考图/u)
  assert.equal((await editor.innerText()).trim(),'')
  await close()
  await frame.locator('#ref').click()
  await page.locator('#workfileOpen').click()
  await page.locator('#workfileInput').setInputFiles({name:'隐私样例.csv',mimeType:'text/csv',
    buffer:Buffer.from('SKU,库存,成本\n甲,300,5\n甲,200,6')})
  await page.locator('#workfileResult').waitFor()
  await page.locator('#workfileAsk').fill('库存大于250，检查重复')
  await page.locator('#workfileRun').click()
  await page.locator('#workfileClose').click()
  await open()
  await button('引用本地分析计数').click()
  const summary=await content.getByLabel('续作内容').inputValue()
  assert.equal(summary,'本地数据分析，共 2 条，匹配 1 条，空白格 0 个，重复 1 组')
  await button('填入聊天草稿').click()
  await command('项目资料：'+summary)
  await open()
  await button('查看原始要求与管理经验').click()
  await expectText('已交付成稿')
  await button('打开所属项目').click()
  await expectText('项目记忆')
  await close()
  for(const kind of ['changed','wrong']) {
    changed=kind==='changed'
    wrong=kind==='wrong'
    await list()
    await choose()
    await page.locator('#workNotice').filter({hasText:'无法核实项目版本'}).waitFor()
    assert.equal(await content.innerText(),'')
    await close()
  }
  wrong=changed=false
  delay=true
  await list()
  await choose()
  const timeout=setTimeout(()=>{
    pending.reject(Error('未发起迟到请求'))
    lessonsReady.reject(Error('未发起经验请求'))
  },5000)
  try {await Promise.all([pending.promise,lessonsReady.promise])} finally {clearTimeout(timeout)}
  employee='beta'
  await page.evaluate(()=>{
    const channel=new BroadcastChannel('dsh-portal')
    channel.postMessage('login')
    channel.close()
  })
  await page.locator('#identity').filter({hasText:employee}).waitFor()
  release.resolve()
  assert.equal(await panel.isVisible(),false)
  await page.locator('#projectOpen').click()
  await expectText('暂无项目')
  assert.doesNotMatch(await content.innerText(),/冬季|西门|甲|待办/u)
  assert.ok(!reads.includes(otherId))
  assert.deepEqual(errors,[])
  console.info('PASS Chrome 项目中心。跨页聚合、按需读取、版本对比、还原草稿、成稿下载、待办、摘要、窄屏、切号及迟到回执。')
} finally {await browser.close()}
