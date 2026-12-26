/** 在隔离的浏览器上下文重放聊天与原单快照，不连接部署环境或服务商。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { portal } from '../../apps/gateway/portal.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage, imageModel, taskReply } from '../../packages/contracts/image.ts'
import { portalUrl } from '../../packages/contracts/session.ts'

const fresh = '00000000-0000-4000-8000-000000000001'
const legacy = '00000000-0000-4000-8000-000000000002'
const file = '00000000-0000-4000-8000-000000000003'
const taskPrefix = '/api/v1/image-tasks/'
const oldLink = '<a href="' + portalUrl + '#image-' + legacy + '">查看进度和成品</a>'
const retiredLink = oldLink.replace(portalUrl, 'http://localhost:18682/portal')
const assistant = 'data-chat-flow-kind="assistant-step"'
const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#369' } }).png().toBuffer()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(10_000)
  let finished = false
  const unexpected: string[] = []
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (url.origin === 'http://workspace.test' && route.request().method() === 'GET') {
      if (path === '/portal') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: portal() })
      if (path === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<main><section id="history" ' + assistant + '><p>模拟文生图任务已登记。' + oldLink + '</p></section>' +
        '<section id="retired" ' + assistant + '><p>真实参考图生图任务已登记。' + retiredLink + '</p></section>' +
        '<section id="user" data-chat-flow-kind="user"><p>' + oldLink + '</p></section>' +
        '<section id="latest" ' + assistant + '></section></main>' })
      const json = (data: unknown) => route.fulfill({ json: { code: 200, data, message: '成功' } })
      if (path === '/api/v1/session') return json({ username: 'fixture-a', csrf: 'fixture', liveChat: false })
      if (path === taskPrefix + fresh || path === taskPrefix + legacy) {
        const taskId = path.slice(taskPrefix.length)
        const done = finished || taskId === legacy
        return json({ taskId, stageCode: done ? ImageStage.Finished : ImageStage.Checking,
          resultCode: done ? ImageResult.Success : null, progress: done ? 100 : 37, isReconciling: false,
          assetId: done ? '1' : null, publicId: done ? file : null, frozenAt: null, failureCode: null,
          executionModeCode: ImageMode.Mock, inputTypeCode: ImageInputType.Text, modelId: imageModel,
          createdAt: '2026-12-25T00:00:00Z', memoryRefs: [] })
      }
      if (path === '/api/v1/files/' + file + '/preview') return route.fulfill({ contentType: 'image/png', body: png })
    }
    unexpected.push(route.request().method() + ' ' + path)
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const frame = page.frameLocator('#workspace')
  const history = frame.locator('#history')
  await history.getByRole('img', { name: '本次生成的图片' }).waitFor()
  await history.evaluate((element, id) => {
    const number = document.createElement('p')
    number.textContent = '任务编号 ' + id
    element.append(number)
  }, legacy)
  await history.getByText('任务编号 ' + legacy, { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await history.getByRole('link').count(), 0)
  assert.doesNotMatch(await history.innerText(), /查看进度和成品|任务编号/u)
  assert.ok(await frame.locator('#user').getByRole('link', { name: '查看进度和成品' }).isVisible())
  const retired = frame.locator('#retired')
  assert.equal(await retired.locator('[data-image-task]').count(), 0)
  await retired.evaluate((element, id) => {
    const number = document.createElement('p')
    number.textContent = '任务编号 ' + id
    element.append(number)
  }, legacy)
  await retired.getByRole('img', { name: '本次生成的图片' }).waitFor()
  assert.equal(await retired.getByRole('link').count(), 0)
  assert.doesNotMatch(await retired.innerText(), /任务编号|查看进度和成品|任务已登记/u)

  const latest = frame.locator('#latest')
  const reply = taskReply({ taskId: fresh, executionModeCode: ImageMode.Mock, inputTypeCode: ImageInputType.Text }, 'a')
  const match = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(reply)
  assert.ok(match)
  await latest.evaluate((element, url) => {
    const p = document.createElement('p')
    const a = document.createElement('a')
    a.href = url
    a.textContent = '模拟文生图'
    p.append(a)
    element.append(p)
  }, match[2])
  // 流式渲染可先插入不完整的文本节点，随后仅更新节点内容。
  await latest.locator('a').evaluate((anchor, label) => {
    const text = anchor.firstChild
    if (!(text instanceof Text)) throw Error('找不到回执正文')
    text.data = label
  }, match[1])
  const card = latest.locator('[data-image-task="' + fresh + '"]')
  await card.getByRole('status').filter({ hasText: '37%' }).waitFor()
  assert.equal(await latest.getByRole('link').count(), 0)
  assert.doesNotMatch(await latest.innerText(), /查看进度和成品|任务编号|任务已登记/u)
  assert.equal(await card.getByRole('img').count(), 0)
  finished = true
  const image = card.getByRole('img', { name: '本次生成的图片' })
  await image.waitFor()
  assert.deepEqual(await image.evaluate(img => img instanceof HTMLImageElement && [img.naturalWidth, img.naturalHeight]), [12, 8])
  assert.equal(await card.count(), 1)
  assert.equal(await page.locator('#imagePanel').isVisible(), false)
  assert.deepEqual(unexpected, [])
  console.log('聊天直接显示 37% 进度并自动展图。旧回执与普通用户链接验证通过。')
} finally {
  await browser.close()
}
