/** 在隔离工作区回放同一条助手消息的多张原单。只读合成数据，不触发生成。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { portal } from '../../apps/gateway/portal.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage, imageModel, taskReply } from '../../packages/contracts/image.ts'

const ids = Array.from({ length: 5 }, (_, i) => '00000000-0000-4000-8000-00000000000' + (i + 1))
const model = { inputTypeCode: ImageInputType.Text, executionModeCode: ImageMode.Live }
const paragraphs = ids.map(taskId => {
  const match = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(taskReply({ taskId, ...model }, 'a'))
  assert.ok(match)
  return '<p><a href="' + match[2] + '">' + match[1] + '</a></p>'
})
const png = await sharp({ create: { width: 18, height: 9, channels: 3, background: '#a41' } }).png().toBuffer()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
  page.setDefaultTimeout(7500)
  await page.clock.install()
  const unexpected: string[] = []
  const reads = ids.map(() => 0)
  const previews = ids.map(() => 0)
  let done = false
  page.on('pageerror', error => unexpected.push(error.message))
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url())
    const json = (data: unknown) => route.fulfill({ json: { code: 200, data, message: '成功' } })
    if (origin === 'http://workspace.test' && route.request().method() === 'GET') {
      if (pathname === '/portal') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: portal() })
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<main data-conversation-session="one"><section data-chat-flow-kind="assistant-step"><div id="row">' +
        paragraphs.slice(0, 2).join('\n') + '</div></section></main>' })
      if (pathname === '/api/v1/session') return json({ username: 'fixture-a', csrf: 'fixture', liveChat: false })
      const id = pathname.split('/')[4]
      const index = ids.indexOf(id)
      if (index >= 0 && pathname === '/api/v1/image-tasks/' + id) {
        reads[index]++
        if (index === 4) return route.fulfill({ status: 404, json: { code: 40401, data: null, message: '找不到该内容' } })
        const failed = index === 2
        const success = index === 1 || index === 0 && done
        return json({ ...model, taskId: id, modelId: imageModel, createdAt: new Date(0).toISOString(),
          stageCode: success || failed ? ImageStage.Finished : ImageStage.Checking,
          resultCode: failed ? ImageResult.Failed : success ? ImageResult.Success : null,
          progress: success ? 100 : failed ? 0 : index === 0 ? 31 : 77,
          failureCode: failed ? Reason.OverLimit : null, isReconciling: false, frozenAt: null,
          assetId: success ? String(index + 1) : null, publicId: success ? id : null, memoryRefs: [] })
      }
      if (index >= 0 && pathname === '/api/v1/files/' + id + '/preview') {
        previews[index]++
        return route.fulfill({ contentType: 'image/png', body: png })
      }
      if (index >= 0 && pathname === '/api/v1/image-tasks/' + id + '/review')
        return json({ ratio: '1:1', credits: 600, costCny: null, statusCode: null, summary: null })
    }
    unexpected.push(route.request().method() + ' ' + pathname)
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const frame = page.frameLocator('#workspace')
  const row = frame.locator('#row')
  const cards = row.locator('[data-image-task]')
  const order = () => cards.evaluateAll(items => items.map(item => item.getAttribute('data-image-task')))
  const sameLine = () => cards.evaluateAll(items => items[0].getBoundingClientRect().y === items[1].getBoundingClientRect().y)
  await cards.nth(0).getByRole('status').filter({ hasText: '31%' }).waitFor()
  await cards.nth(1).getByRole('img').waitFor()
  assert.equal(await sameLine(), true)
  assert.deepEqual(await order(), ids.slice(0, 2))
  assert.equal(await cards.nth(0).getByRole('img').count(), 0)
  // 流式渲染追加三段，已显示的成品不重新下载。
  await row.evaluate((el, html) => {
    const log = document.createElement('blockquote')
    log.textContent = '共调用 1 次工具'
    el.prepend(log)
    el.insertAdjacentHTML('beforeend', html)
  }, paragraphs.slice(2).join('\n'))
  await cards.nth(2).getByText('未提交，额度不足').waitFor()
  await cards.nth(3).getByRole('status').filter({ hasText: '77%' }).waitFor()
  await cards.nth(4).getByText('找不到该内容').waitFor()
  assert.equal(await sameLine(), true)
  assert.equal(await row.locator('blockquote').innerText(), '共调用 1 次工具')
  assert.deepEqual(await order(), ids)
  assert.equal(await row.getByRole('link').count(), 0)
  assert.doesNotMatch(await row.innerText(), /任务编号|任务已登记|查看进度和成品|00000000-/u)
  for (const index of ids.keys()) assert.ok((await cards.nth(index).innerText()).includes('第 ' + (index + 1) + ' 张'))
  await page.setViewportSize({ width: 360, height: 740 })
  assert.equal(await sameLine(), false)
  assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth))
  done = true
  await page.clock.fastForward(3200)
  await cards.nth(0).getByRole('img').waitFor()
  await cards.nth(0).getByText(/600 积分/u).waitFor()
  assert.equal(await row.getByRole('img').count(), 2)
  assert.deepEqual(await order(), ids)
  assert.deepEqual(previews, [1, 1, 0, 0, 0])
  assert.equal(reads[1], 1)
  assert.equal(reads[2], 1)
  assert.equal(reads[4], 1)
  const urls = await row.getByRole('img').evaluateAll(images => images.map(img => img.getAttribute('src')))
  await frame.locator('main').evaluate(el => el.setAttribute('data-conversation-session', 'two'))
  await cards.first().waitFor({ state: 'detached' })
  assert.equal(await row.getByRole('link').count(), 0)
  const snapshot = reads.slice()
  assert.ok(await page.evaluate(async sources =>
    (await Promise.all(sources.map(url => url?.startsWith('blob:') && fetch(url).then(() => false, () => true)))).every(Boolean), urls))
  await frame.locator('main').evaluate(el => el.setAttribute('data-conversation-session', 'one'))
  await cards.nth(1).getByRole('img').waitFor()
  await cards.nth(3).getByRole('status').filter({ hasText: '77%' }).waitFor()
  assert.deepEqual(await order(), ids)
  await row.evaluate(el => el.replaceChildren())
  await page.clock.fastForward(3200)
  assert.equal(reads[3], snapshot[3] + 1)
  assert.deepEqual(unexpected, [])
  console.log('同条对话原序展图、分项进度与费用、失败隔离、窄屏布局、切换释放与停查通过')
} finally {
  await browser.close()
}
