import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { credentials } from '../../scripts/enterprise.ts'
import { pilotOrigin, portalUrl } from '../../packages/contracts/session.ts'

const slots = ['a', 'b'] as const
type Slot = typeof slots[number]
const run = randomUUID().slice(0, 8)
const prompts = { a: '甲组附件核对' + run, b: '乙组文字核对' + run }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const file = { name: 'enterprise.png', mimeType: 'image/png', buffer: png }
const input = '[data-composer-input][contenteditable="true"]'
const iframe = 'iframe#workspace'
const reply = (n: number) => `本地模拟对话完成。动态上下文检查通过，工具检查通过，本轮收到 ${n} 张图片。`
let stage = '启动独立 Chrome'

function context(browser: Browser) {
  return browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } })
}

async function checkRoot(session: BrowserContext, expected: 200 | 401) {
  const response = await session.request.get(pilotOrigin + '/', { maxRedirects: 0, timeout: 10_000 })
  try {
    assert.equal(response.status(), expected)
  } finally {
    await response.dispose()
  }
}

async function workspace(page: Page, slot: Slot) {
  const frame = page.frameLocator(iframe)
  await frame.locator(input).first().waitFor()
  assert.equal(await page.locator(iframe).count(), 1)
  assert.equal(page.url(), portalUrl)
  assert.equal(await page.locator('#identity').textContent(), credentials(slot).username)
  const child = page.mainFrame().childFrames().find(candidate => candidate.url().startsWith(pilotOrigin + '/'))
  assert.ok(child && !new URL(child.url()).searchParams.has('token'))
  const next = frame.getByText('继续', { exact: true }).first()
  if (await next.isVisible()) await next.click()
  return frame
}

async function login(session: BrowserContext, slot: Slot) {
  stage = slot + ' 访客访问'
  await checkRoot(session, 401)
  const page = await session.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(portalUrl)
  await page.locator('#login').waitFor()
  assert.equal(await page.locator('#username').inputValue(), '')
  assert.equal(await page.locator('iframe').count(), 0)
  stage = slot + ' 登录与内嵌工作区'
  const account = credentials(slot)
  await page.locator('#username').fill(account.username)
  await page.locator('#password').fill(account.password)
  await page.locator('#login').click()
  await page.locator('#chat-mode').filter({ hasText: '本地模拟对话' }).waitFor({timeout: 5000})
  await workspace(page, slot)
  return page
}

async function submit(page: Page, slot: Slot) {
  stage = slot + ' 新会话'
  const frame = page.frameLocator(iframe)
  await frame.getByText('新会话', { exact: true }).first().click()
  await frame.getByText('探索未至之境', { exact: true }).waitFor()
  const box = frame.locator(input).first()
  const send = frame.getByRole('button', { name: '发送消息', exact: true })
  await box.fill(prompts[slot])
  if (slot === 'a') {
    stage = 'a 对话附件上传'
    await frame.locator('input[type=file]').first().setInputFiles(file)
    await frame.getByRole('button', { name: /enterprise\.png/ }).first().waitFor()
  }
  stage = slot + ' 本轮上下文和工具结果'
  await send.click()
  await frame.getByText(reply(slot === 'a' ? 1 : 0), { exact: true }).waitFor()
  if (slot === 'a') {
    stage = 'a 下一轮不重复计算历史附件'
    await box.fill('请再检查本轮输入')
    await send.click()
    await frame.getByText(reply(0), { exact: true }).waitFor()
  }
}

async function history(page: Page, slot: Slot) {
  const frame = await workspace(page, slot)
  const own = frame.getByText(prompts[slot], { exact: true }).first()
  await own.waitFor()
  assert.equal(await frame.getByText(prompts[slot === 'a' ? 'b' : 'a'], { exact: true }).count(), 0)
  await own.click()
  await frame.getByText(reply(0), { exact: true }).waitFor()
  if (slot === 'a') await frame.getByText(reply(1), { exact: true }).waitFor()
}

async function refresh(page: Page, slot: Slot) {
  stage = slot + ' 内嵌工作区刷新'
  await Promise.all([
    page.waitForEvent('framenavigated', frame => frame.parentFrame() === page.mainFrame()),
    page.locator(iframe).evaluate((frame: HTMLIFrameElement) => frame.contentWindow!.location.reload()),
  ])
  await history(page, slot)
  stage = slot + ' 入口刷新和历史隔离'
  await page.reload()
  await history(page, slot)
}

/** 同一浏览器内切换账号时，连缓存中尚未发送的输入也只能由原账号读取。 */
async function draft(page: Page) {
  const frame = page.frameLocator(iframe)
  await frame.getByText('新会话', { exact: true }).first().click()
  const editor = frame.locator(input).first()
  await editor.waitFor()
  const marker = '未发送草稿' + run
  await editor.fill(marker)
  const child = page.mainFrame().childFrames()[0]
  const handle = await child.waitForFunction(value =>
    Object.keys(localStorage).find(key => localStorage.getItem(key)?.includes(value)), marker)
  const key = await handle.jsonValue()
  assert.ok(key)
  return { key, marker }
}

async function checkDraft(page: Page, sample: {key: string; marker: string}, expected: boolean) {
  for (const frame of [page.mainFrame(), page.mainFrame().childFrames()[0]]) {
    const found = await frame.evaluate(({key, marker}) =>
      localStorage.getItem(key)?.includes(marker) ?? false, sample)
    assert.equal(found, expected)
    if (!expected) assert.equal(await frame.evaluate(key => Object.keys(localStorage).includes(key), sample.key), false)
  }
}

async function drawer(page: Page, slot: Slot, id: string) {
  stage = slot + ' 文件抽屉'
  await page.locator('#files').click()
  await page.locator('#drawer').waitFor()
  await page.locator('#total').filter({ hasText: /共 \d+ 个/ }).waitFor()
  const row = page.locator('#list li').filter({ hasText: '#' + id })
  if (slot === 'a') {
    stage = 'a 上传私有 PNG'
    await page.locator('#assetId').fill(id)
    await page.locator('#assetFile').setInputFiles(file)
    await page.locator('#upload').click()
    await page.locator('#fileNote.ok').filter({ hasText: '上传成功' }).waitFor()
    stage = 'a 核对缩略图解码'
    const thumbnail = row.locator('img[src^="blob:"]')
    await thumbnail.waitFor()
    assert.ok(await thumbnail.evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      return img.naturalWidth > 0 && img.naturalHeight > 0
    }))
  } else {
    assert.equal(await row.count(), 0)
  }
  await page.locator('#close').click()
  await page.locator('#drawer').waitFor({ state: 'hidden' })
}

async function logout(browser: Browser, page: Page, slot: Slot) {
  stage = slot + ' 注销前复核原会话'
  // 只在临时上下文内保留注销前的 Cookie，先确认同一份 Cookie 能访问，排除空会话误判。
  const before = await context(browser)
  try {
    const cookies = await page.context().cookies(pilotOrigin + '/')
    assert.ok(cookies.length > 0)
    await before.addCookies(cookies)
    await checkRoot(before, 200)
    stage = slot + ' 注销后清空页面'
    await page.locator('#logout').click()
    await page.locator('#login').waitFor()
    assert.equal(await page.locator('iframe').count(), 0)
    assert.equal(await page.locator('#identity').textContent(), '')
    assert.equal(await page.locator('#list li').count(), 0)
    assert.equal(await page.locator('#drawer').isVisible(), false)
    stage = slot + ' 注销后原会话失效'
    await checkRoot(page.context(), 401)
    await before.clearCookies()
    await before.addCookies(cookies)
    await checkRoot(before, 401)
  } finally {
    await before.close()
  }
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    // 两个独立浏览器上下文在同一地址同时登录，再在同一上下文内依次切换。
    const pages = { a: await login(await context(browser), 'a'), b: await login(await context(browser), 'b') }
    for (const slot of slots) await submit(pages[slot], slot)
    console.log('通过 · 同一入口双账号登录，A 带图和下一轮无图，B 纯文字，均收到动态上下文与工具回执')
    const id = String(randomInt(100_000_000_000, 1_000_000_000_000))
    for (const slot of slots) await drawer(pages[slot], slot, id)
    console.log('通过 · A 的合成 PNG 可解码预览，B 的文件首页未出现该素材')
    for (const slot of slots) await refresh(pages[slot], slot)
    console.log('通过 · 工作区与入口刷新后保持登录，两边仅找到自己的会话标记')
    for (const slot of slots) await logout(browser, pages[slot], slot)
    for (const slot of slots) await pages[slot].context().close()
    console.log('通过 · 注销后移除内嵌页面，原会话和访客均无法访问工作区')
    // 清空浏览器缓存、站点存储和 Cookie 后再查，避免把本地缓存当作持久化证据。
    const fresh = await context(browser)
    let sample: Awaited<ReturnType<typeof draft>> | undefined
    for (const slot of slots) {
      const page = await login(fresh, slot)
      stage = slot + ' 重新登录后核对本人历史'
      await history(page, slot)
      stage = slot + ' 验证未发送草稿隔离'
      if (slot === 'a') sample = await draft(page)
      else {
        assert.ok(sample)
        await checkDraft(page, sample, false)
      }
      await logout(browser, page, slot)
      await page.close()
    }
    assert.ok(sample)
    const again = await login(fresh, 'a')
    await checkDraft(again, sample, true)
    await logout(browser, again, 'a')
    await fresh.close()
    console.log('通过 · 重新登录恢复本人历史，A、B、A 依次登录时仅本人可访问草稿缓存')
  } finally {
    await browser.close()
  }
}

// 不输出页面内容、异常文本、凭据或带参数的导航地址。
main().catch((error: unknown) => {
  console.error('未通过 · ' + stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
