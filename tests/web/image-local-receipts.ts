/** 仅在浏览器拦截合成的会话、任务和图片，拒绝外部网络与写请求。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { portal } from '../../apps/gateway/portal.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { ImageEngine } from '../../packages/contracts/image-engine.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage, imageModel, taskReply } from '../../packages/contracts/image.ts'

const ready = '00000000-0000-4000-8000-000000000001'
const failed = '00000000-0000-4000-8000-000000000002'
const file = '00000000-0000-4000-8000-000000000003'
const path = '/api/v1/image-tasks'
const png = await sharp({ create: { width: 24, height: 18, channels: 3, background: '#369' } }).png().toBuffer()
let finished = false
let reviewRatio = '4:3'
let engineCode: number = ImageEngine.Local
let unknown = false
function receipt(taskId: string) {
  const reply = taskReply({ taskId, inputTypeCode: ImageInputType.Reference, executionModeCode: ImageMode.Live,
    engineCode: ImageEngine.Local }, 'a')
  const link = /^\[(本地换背景任务已登记。)\]\(([^)]+)\)$/u.exec(reply)
  assert.ok(link)
  return '<div data-chat-flow-kind="assistant-step"><p><a href="' + link[2] + '">' + link[1] + '</a></p></div>'
}

function task(taskId: string) {
  const failure = taskId === failed
  const success = !failure && finished
  return {
    taskId, engineCode: ImageEngine.Local, inputTypeCode: ImageInputType.Reference, executionModeCode: ImageMode.Live,
    createdAt: new Date(0).toISOString(), modelId: imageModel, memoryRefs: [], frozenAt: null, isReconciling: false,
    stageCode: failure || success ? ImageStage.Finished : ImageStage.Registered,
    resultCode: failure ? ImageResult.Failed : success ? ImageResult.Success : null,
    progress: success ? 100 : 0, failureCode: failure ? Reason.UnsupportedImageOptions : null,
    assetId: success ? '812' : null, publicId: success ? file : null,
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(6500)
  const unexpected: string[] = []
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url())
    const json = (data: unknown) => route.fulfill({ json: { code: 200, data, message: '成功' } })
    if (origin === 'http://workspace.test' && route.request().method() === 'GET') {
      if (pathname === '/portal') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: portal() })
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: receipt(ready) + receipt(failed) })
      if (pathname === '/api/v1/session') return json({ username: 'fixture-a', csrf: 'test', liveChat: false })
      if (pathname === path + '/' + ready) return json(task(ready))
      if (pathname === path + '/' + failed) return json(task(failed))
      if (pathname === path + '/' + ready + '/review') return json({
        engineCode, credits: 0, costCny: '0', ratio: reviewRatio, width: 24, height: 18,
        statusCode: 30, summary: '主体完整',
      })
      if (pathname === path) return json({ items: unknown ? [{ ...task(ready), engineCode: 99 }] : [task(ready), task(failed)], nextCursor: null })
      if (pathname === path + '/mode') return json({ executionModeCode: ImageMode.Live })
      if (pathname === path + '/usage') return json({
        periodCode: 20, attempts: 0, successes: 0, credits: 0, costCny: '0', unknownCredits: 0, unknownCost: 0,
        localTasks: 2, localSuccesses: 1, modelCalls: 3, inputTokens: 400, outputTokens: 100,
      })
      if (['preview', 'thumbnail'].some(action => pathname === '/api/v1/files/' + file + '/' + action))
        return route.fulfill({ contentType: 'image/png', body: png })
    }
    unexpected.push(pathname)
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const frame = page.frameLocator('#workspace')
  const success = frame.locator('[data-image-task="' + ready + '"]')
  const failure = frame.locator('[data-image-task="' + failed + '"]')
  await success.getByText('正在本地更换背景').waitFor()
  assert.equal(await success.getByRole('img').count(), 0)
  await failure.getByText(/请换用纯色底图.*未向 Grsai 提交/u).waitFor()
  assert.equal(await failure.getByRole('img').count(), 0)
  finished = true
  await success.getByRole('img', { name: '本次生成的图片' }).waitFor()
  await success.getByText('质检通过 · 主体完整').waitFor()
  assert.match(await success.innerText(), /已生成 · 本地换背景/u)
  assert.match(await success.innerText(), /24 × 18 像素 · 4:3 · Grsai 生图 0 积分/u)
  assert.doesNotMatch(await frame.locator('body').innerText(), /GPT|任务编号|任务已登记|待核对|正在提交|正在优化/u)
  assert.equal(await page.locator('#imagePanel').isVisible(), false)

  await page.locator('#images').click()
  const totals = page.locator('#imageUsageTotals')
  await totals.getByText(/本地换背景成功 1 \/ 登记 2 次/u).waitFor()
  assert.match(await totals.innerText(), /Grsai 成功 \/ 提交\s*0 \/ 0/u)
  assert.match(await totals.innerText(), /模型调用 3 次/u)
  const list = page.locator('#imageList')
  const bill = list.locator('[data-image-review]')
  await bill.getByText(/Grsai 生图 0 积分/u).waitFor()
  assert.doesNotMatch(await list.innerText(), /GPT|真实|待核对/u)
  assert.equal(await list.getByText('本地', { exact: true }).count(), 2)
  reviewRatio = '1:1'
  await page.locator('#imageRefresh').click()
  await bill.getByText('24 × 18 像素 · Grsai 生图 0 积分', { exact: true }).waitFor()
  engineCode = ImageEngine.Provider
  await page.locator('#imageRefresh').click()
  await bill.getByText('暂时无法读取质检与用量。').waitFor()
  assert.doesNotMatch(await bill.innerText(), /积分|质检通过/u)
  unknown = true
  await page.locator('#imageRefresh').click()
  await list.getByText('未知状态').waitFor()
  assert.equal(await list.getByRole('img').count(), 0)
  assert.doesNotMatch(await list.innerText(), /GPT|本地|真实/u)
  assert.deepEqual(unexpected, [])
  console.log('PASS 本地换背景聊天直接展图、失败引导、质检、实际尺寸、零生图积分和独立用量，拒绝错配回执')
} finally {
  await browser.close()
}
