import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chromium, type Browser, type Page } from 'playwright-core'
import { origins, readLink, slots, type Slot } from '../../scripts/launch.ts'

const run = randomUUID().slice(0, 8)
const prompts = { a: '甲组附件检查' + run, b: '乙组文字检查' + run }
const input = '[data-composer-input][contenteditable="true"]'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const response = (n: number) => `本地模拟对话完成。动态上下文检查通过，工具检查通过，本轮收到 ${n} 张图片。`
let stage = '核对试点容器'

function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim()
}

function checkDeployment() {
  const ids = docker('compose', 'ps', '-q', 'web-a', 'web-b').split('\n')
  assert.equal(ids.length, 2)
  const modes = docker('inspect', '--format', '{{.HostConfig.NetworkMode}} {{.State.Health.Status}}', ...ids)
  assert.deepEqual(modes.split('\n'), ['none healthy', 'none healthy'])
}

async function loginChecks() {
  const links = { a: readLink('a'), b: readLink('b') }
  for (const slot of slots) {
    const other = slot === 'a' ? 'b' : 'a'
    for (const path of ['', new URL(links[other]).search]) {
      const denied = await fetch(origins[slot] + '/' + path, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
      assert.equal(denied.status, 401)
      assert.equal(denied.headers.has('set-cookie'), false)
      await denied.body?.cancel()
    }
  }
  console.log('通过 · A/B 的匿名请求和对方启动凭据均被拒绝')
  return links
}

async function openWorkspace(browser: Browser, slot: Slot, link: string) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(20_000)
  await page.goto(link)
  await page.locator(input).first().waitFor()
  assert.equal(new URL(page.url()).origin, origins[slot])
  assert.ok(!new URL(page.url()).searchParams.has('token'))
  const next = page.getByText('继续', { exact: true })
  if (await next.isVisible()) await next.click()
  return page
}

async function submit(page: Page, slot: Slot) {
  const box = page.locator(input).first()
  const send = page.getByRole('button', { name: '发送消息', exact: true })
  stage = slot + ' 打开新会话'
  await page.getByText('新会话', { exact: true }).first().click()
  await page.getByText('探索未至之境', { exact: true }).waitFor()
  await box.fill(prompts[slot])
  stage = slot + ' 等待输入就绪'
  if (slot === 'a') {
    await page.locator('input[type=file]').first().setInputFiles({ name: 'pilot.png', mimeType: 'image/png', buffer: png })
    await page.getByRole('button', { name: /pilot\.png/ }).first().waitFor()
  }
  // 官方 Web 收到附件上传回执之后才允许发送，点击会等待这个按钮可用。
  await send.click()
  stage = slot + ' 首轮工具结果'
  await page.getByText(response(slot === 'a' ? 1 : 0), { exact: true }).waitFor()
  if (slot === 'a') {
    // 第二轮没有选图，不能把历史附件再次算入本轮。
    stage = 'a 次轮不沿用历史图片'
    await box.fill('再检查一次当前输入')
    await send.click()
    await page.getByText(response(0), { exact: true }).waitFor()
  }
}

async function history(page: Page, slot: Slot) {
  const own = page.getByText(prompts[slot], { exact: true }).first()
  await own.waitFor()
  assert.equal(await page.getByText(prompts[slot === 'a' ? 'b' : 'a'], { exact: true }).count(), 0)
  await own.click()
  await page.getByText(response(0), { exact: true }).waitFor()
  if (slot === 'a') await page.getByText(response(1), { exact: true }).waitFor()
}

async function main() {
  checkDeployment()
  stage = '启动凭据隔离'
  const links = await loginChecks()
  stage = '启动独立浏览器上下文'
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const pages = { a: await openWorkspace(browser, 'a', links.a), b: await openWorkspace(browser, 'b', links.b) }
    for (const slot of slots) {
      stage = slot + ' 本轮输入、规则和工具'
      await submit(pages[slot], slot)
      console.log('通过 · ' + slot.toUpperCase() + ' 本轮输入、规则和模拟工具')
    }
    for (const slot of slots) {
      stage = slot + ' 刷新和会话列表'
      await pages[slot].reload()
      await history(pages[slot], slot)
      await pages[slot].context().close()
    }
    console.log('通过 · 刷新后两边均可打开自己的测试会话，列表未出现对方样例')
    if (process.argv.includes('--restart')) {
      stage = '重启并重新核对隔离'
      docker('compose', 'stop')
      docker('compose', 'up', '-d', '--no-build', '--wait', '--wait-timeout', '90')
      checkDeployment()
      const fresh = await loginChecks()
      for (const slot of slots) {
        stage = slot + ' 重启后恢复会话'
        await history(await openWorkspace(browser, slot, fresh[slot]), slot)
      }
      console.log('通过 · 重启、重新登录后恢复各自测试会话')
    }
  } finally {
    await browser.close()
  }
}

// 浏览器错误可能包含导航 URL。测试输出只显示步骤和错误类型。
main().catch((error: unknown) => {
  console.error('未通过 · ' + stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
