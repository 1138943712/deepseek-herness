/** 隔离回放当前作品与历史分支。全部请求由本页模拟，禁止发起生成或访问真实素材。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { portal } from '../../apps/gateway/portal.ts'
import { ImageInputType, ImageMode, ImageStage, ImageResult, imageModel, type ImageVersion } from '../../packages/contracts/image.ts'
import { portalUrl } from '../../packages/contracts/session.ts'

function uuid(n: number) {
  return '00000000-0000-4000-8000-' + n.toString().padStart(12, '0')
}
const versions = Array.from({ length: 21 }, (_, i): ImageVersion => ({
  taskId: uuid(21 - i), publicId: uuid(121 - i), assetId: String(121 - i),
  versionNo: 21 - i, parentVersionNo: i === 20 ? null : i === 0 ? 1 : 20 - i,
  executionModeCode: ImageMode.Live, createdAt: new Date(2026, 0, 21 - i).toISOString(),
}))
const latest = versions[0]
const task = {
  taskId: latest.taskId, publicId: latest.publicId, assetId: latest.assetId, inputTypeCode: ImageInputType.Reference,
  executionModeCode: latest.executionModeCode, createdAt: latest.createdAt, stageCode: ImageStage.Finished,
  resultCode: ImageResult.Success, modelId: imageModel, frozenAt: null, failureCode: null, progress: 100,
  memoryRefs: [], isReconciling: false,
}
const taskPath = '/api/v1/image-tasks/' + latest.taskId
const png = (width: number) => sharp({ create: { width, height: 12, channels: 3, background: '#326' } }).png().toBuffer()
const [oldImage, newImage] = await Promise.all([png(12), png(21)])
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(6000)
  const unexpected: string[] = []
  let failHistory = true
  let loggedIn = true
  const release = Promise.withResolvers<void>()
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText(text: string) { document.documentElement.dataset.copied = text },
    } })
  })
  await page.route('**/*', async route => {
    const { origin, pathname, search } = new URL(route.request().url())
    const json = (data: unknown) => route.fulfill({ json: { code: 200, data, message: '成功' } })
    if (origin === 'http://workspace.test' && route.request().method() === 'GET') {
      if (pathname === '/portal') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: portal() })
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<div data-chat-flow-kind="assistant-step"><p><a href="' + portalUrl + '#image-' + task.taskId +
        '">真实参考图生图任务已登记。</a></p></div>' })
      if (pathname === '/api/v1/session') return json({ username: loggedIn ? 'fixture-a' : null, csrf: 'test', liveChat: true })
      if (pathname === '/api/v1/image-tasks') return json({ items: [task], nextCursor: null })
      if (pathname === '/api/v1/image-tasks/mode') return json({ executionModeCode: ImageMode.Live })
      if (pathname === taskPath) return json(task)
      if (pathname === taskPath + '/versions') {
        if (failHistory) return json({ items: [{ ...latest, assetId: '../wrong' }], nextCursor: null })
        if (!search) return json({ items: versions.slice(0, 20), nextCursor: versions[19].taskId })
        if (search === '?cursor=' + versions[19].taskId) return json({ items: versions.slice(20), nextCursor: null })
      }
      const entry = versions.find(item => pathname.startsWith('/api/v1/files/' + item.publicId + '/'))
      if (entry && /\/(preview|thumbnail|download)$/u.test(pathname)) {
        if (entry.versionNo === 20 && pathname.endsWith('/preview')) {
          await release.promise
        }
        if (entry.versionNo === 19 && pathname.endsWith('/preview'))
          return route.fulfill({ status: 404, json: { code: 40401, data: null, message: '找不到该内容' } })
        return route.fulfill({ contentType: 'image/png', body: entry === latest ? newImage : oldImage })
      }
    }
    unexpected.push(pathname)
    await route.abort()
  })
  await page.goto('http://workspace.test/portal')
  const preview = page.locator('#imagePreview[open]')
  const full = preview.locator('#imageFull')
  const copy = preview.locator('#imageVersionCopy')
  const version = (n: number) => preview.getByRole('button', { name: '第 ' + n + ' 版', exact: true })
  const ready = async (width: number) => {
    await preview.locator('#imageVersionCopy:enabled').waitFor()
    assert.equal(await full.evaluate(img => img instanceof HTMLImageElement && img.naturalWidth), width)
  }
  await page.frameLocator('#workspace').getByRole('button', { name: '查看成品和历史版本' }).click()
  await ready(21)
  const retry = preview.getByRole('button', { name: '重新读取' })
  await retry.waitFor()
  assert.equal(await preview.locator('[aria-pressed]').count(), 0)
  failHistory = false
  await retry.click()
  await version(21).waitFor()
  assert.equal(await preview.locator('#imageTitle').textContent(), '第 21 版 · 基于第 1 版')
  assert.equal(await version(21).getAttribute('aria-pressed'), 'true')
  await version(19).click()
  await preview.getByText(/暂时无法读取图片/u).waitFor()
  assert.ok(await copy.isDisabled())
  assert.equal(await full.getAttribute('src'), null)
  await Promise.all([
    page.waitForRequest('**/files/' + versions[1].publicId + '/preview'),
    version(20).click(),
  ])
  assert.ok(await copy.isDisabled())
  await preview.getByRole('button', { name: '更早版本' }).click()
  await version(1).click()
  await ready(12)
  release.resolve()
  await copy.click()
  assert.equal(await page.locator('html').getAttribute('data-copied'), '【参考图 #101】')
  const [file] = await Promise.all([page.waitForEvent('download'), preview.locator('#imageVersionDownload').click()])
  assert.equal(file.suggestedFilename(), 'image-101.png')
  await file.delete()
  assert.equal(await version(1).getAttribute('aria-pressed'), 'true')
  assert.equal(await preview.locator('#imageTitle').textContent(), '第 1 版')
  assert.ok(await preview.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  await preview.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#imageVersions button').count(), 0)
  assert.equal(await page.locator('#imageFull').getAttribute('src'), null)

  await page.setViewportSize({ width: 1440, height: 940 })
  await page.locator('#images').click()
  await page.getByRole('button', { name: '查看成品与版本' }).click()
  await ready(21)
  await version(21).waitFor()
  loggedIn = false
  await page.evaluate(() => new BroadcastChannel('dsh-portal').postMessage('logout'))
  await page.locator('#login').waitFor()
  assert.equal(await page.locator('#imageFull').getAttribute('src'), null)
  assert.equal(await page.locator('#imageVersions button').count(), 0)
  assert.equal(await page.locator('#imageList li').count(), 0)
  assert.deepEqual(unexpected, [])
  console.log('对话与面板版本切换、历史分支、翻页、错序响应、权限失败、复制下载和退出清理通过')
} finally {
  await browser.close()
}
