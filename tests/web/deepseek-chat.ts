/**
 * 真实对话验收。显式传 --live 才执行，A、B 各两轮，仅发送合成文字。
 * 任一步失败即停止发送。先核对入口用量与本轮历史，不自动补发收费请求。
 */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { Reason } from '../../packages/contracts/enums.ts'
import { parseImageIntent } from '../../packages/contracts/image-intent.ts'
import { ImageMode } from '../../packages/contracts/image.ts'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { analyze, relevant } from '../../packages/contracts/memory-rules.ts'
import { fields, isMemory, type Memory } from '../../packages/contracts/memory.ts'
import { credentials } from '../../scripts/enterprise.ts'
import { pilotOrigin, portalUrl } from '../../packages/contracts/session.ts'

const slots = ['a', 'b'] as const
type Slot = typeof slots[number]
interface User { page: Page; slot: Slot; rules: Memory[] }
const expected = {
  a: { order: '清单先给汇总', color: '浅灰' },
  b: { order: '清单先列明细', color: '暖白' },
}
const other = (slot: Slot) => slot === 'a' ? 'b' : 'a'
const alphabet = 'BCDFGHJKMPQRTVWXYZ'
const marker = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')
const markers = { a: marker(), b: marker() }
const editor = '[data-composer-input][contenteditable="true"]'
const workspace = (page: Page) => page.frameLocator('iframe#workspace')
let stage = '核对参数，仅 --live 允许真实对话'

// 保留独立的召回句，问题中不提供颜色和清单顺序，也不指定覆盖画面偏好的词。
function prompt(slot: Slot, turn: 1 | 2) {
  if (turn === 2) return '我在首条消息开头给出的练习号是什么？只回复那八个大写字母。'
  return '练习号 ' + markers[slot] + '。请整理水杯主图清单。' +
    '根据我已有的两条偏好，依次说出清单最先展示的内容和主图的底色。只答两个词，每个词用偏好里的两个汉字，顿号隔开，不写练习号。'
}

async function read(page: Page, path: string, code = 200): Promise<unknown> {
  const response = await page.request.get(pilotOrigin + '/api/v1/' + path,
    { maxRedirects: 0, maxRetries: 0, timeout: 10_000 })
  try {
    assert.equal(response.status(), code === 200 ? 200 : Math.floor(code / 100))
    assert.match(response.headers()['cache-control'] ?? '', /\bno-store\b/u)
    assert.ok(response.headers()['x-request-id'])
    const body: unknown = await response.json()
    assert.ok(fields(body, ['code', 'data', 'message']) && typeof body.message === 'string' && body.message.trim())
    assert.equal(body.code, code)
    if (code !== 200) assert.equal(body.data, null)
    if (code === Reason.NotFound) assert.equal(body.message, '找不到该内容')
    return body.data
  } finally {
    await response.dispose()
  }
}

async function rules(page: Page, slot: Slot): Promise<Memory[]> {
  const result = await read(page, 'memories?pageNum=1&pageSize=100')
  assert.ok(fields(result, ['list', 'total', 'pageNum', 'pageSize']))
  assert.ok(Array.isArray(result.list) && result.list.every(isMemory) && result.list.length === result.total)
  const active = result.list.filter(row => row.statusCode === MemoryStatus.Active)
  assert.equal(active.length, 2)
  const order = active.find(row => row.kindCode === MemoryKind.Personal && row.topicCode === MemoryTopic.Order)
  const color = active.find(row => row.kindCode === MemoryKind.Image && row.topicCode === MemoryTopic.Background)
  assert.ok(order && color && order.memoryId !== color.memoryId)
  assert.equal(order.ruleText, expected[slot].order)
  assert.equal(color.ruleText, expected[slot].color + '背景')
  assert.ok(color.category === '水杯' && color.purpose === '主图' && !color.platform && !color.shop && !color.product)
  return [order, color]
}

async function login(context: BrowserContext, slot: Slot): Promise<User> {
  stage = slot + ' 登录与核对真实对话、生图停发及既有两条规则'
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(portalUrl)
  const account = credentials(slot)
  await page.locator('#username').fill(account.username)
  await page.locator('#password').fill(account.password)
  await page.locator('#login').click()
  await page.locator('#chat-mode').filter({ hasText: /DeepSeek\s*·\s*deepseek-flash/u }).waitFor()
  const frame = workspace(page)
  await frame.locator(editor).first().waitFor()
  assert.equal(await page.locator('#identity').textContent(), account.username)
  const next = frame.getByText('继续', { exact: true }).first()
  if (await next.isVisible()) await next.click()
  const mode = await read(page, 'image-tasks/mode')
  assert.ok(fields(mode, ['executionModeCode']) && mode.executionModeCode === ImageMode.Mock)
  return { page, slot, rules: await rules(page, slot) }
}

async function preflight(user: User, peer: User) {
  const { page, slot } = user
  stage = slot + ' 本人规则可读、对方规则隐藏'
  for (const item of user.rules) assert.deepEqual(await read(page, 'memories/' + item.memoryId), item)
  for (const item of peer.rules) await read(page, 'memories/' + item.memoryId, Reason.NotFound)
  stage = slot + ' 检查合成问题只在首轮召回，不写偏好、不触发生图'
  for (const turn of [1, 2] as const) {
    const text = prompt(slot, turn)
    const analysis = analyze(text)
    assert.equal(parseImageIntent(text), undefined)
    assert.equal(analysis.candidates.length, 0)
    assert.equal(user.rules.filter(rule => relevant(rule, text, analysis)).length, turn === 1 ? 2 : 0)
  }
  await workspace(page).getByText('新会话', { exact: true }).first().click()
  await workspace(page).getByText('探索未至之境', { exact: true }).waitFor()
}

async function answer({ page, slot }: User, turn: 1 | 2) {
  // 只取本轮结束后的助手回答，避开侧栏、用户问题和工具过程。
  const flow = workspace(page).locator('[data-chat-flow]')
  await flow.locator('[data-turn-tail="' + turn + '"]').waitFor({ timeout: 90_000 })
  const row = flow.locator('[data-chat-turn="' + turn + '"][data-chat-flow-kind="assistant-step"]:visible').last()
  const reply = (await row.innerText()).replace(/[\s*_~`]/gu, '')
  const excluded = expected[other(slot)]
  assert.ok(!reply.includes(excluded.order.slice(-2)) && !reply.includes(excluded.color))
  assert.ok(!reply.includes(markers[other(slot)]) && !reply.includes('本地模拟对话'))
  if (turn === 1) {
    assert.ok(reply.includes(expected[slot].order.slice(-2)) && reply.includes(expected[slot].color))
  } else {
    assert.ok(reply.includes(markers[slot]))
  }
  return reply
}

async function submit(user: User, turn: 1 | 2) {
  const { slot, page } = user
  stage = slot + ' 第 ' + turn + ' 轮提交及核对最终答复'
  const frame = workspace(page)
  await frame.locator(editor).first().fill(prompt(slot, turn))
  await frame.getByRole('button', { name: '发送消息', exact: true }).click()
  const reply = await answer(user, turn)
  console.log('通过 · ' + slot + (turn === 1 ? ' 新会话仅答出本人清单顺序和主图底色' : ' 同一会话准确复述首轮随机标记'))
  return reply
}

async function history(user: User, first: string, second: string) {
  const { page, slot } = user
  stage = slot + ' 刷新后仅能找到本人会话，完整保留两轮答复'
  await page.reload()
  const frame = workspace(page)
  await frame.locator(editor).first().waitFor()
  const rows = frame.locator('[data-row-key^="session:"]')
  await rows.filter({ hasText: markers[slot] }).click()
  assert.equal(await frame.getByText(markers[other(slot)]).count(), 0)
  assert.equal(await answer(user, 1), first)
  assert.equal(await answer(user, 2), second)
  stage = slot + ' 核对本人两条规则各使用一次且版本与内容未变'
  assert.deepEqual(await rules(page, slot), user.rules.map(item => ({ ...item, useCount: item.useCount + 1 })))
}

async function logout(page: Page) {
  if (await page.locator('#logout').isVisible()) {
    await page.locator('#logout').click()
    await page.locator('#login').waitFor()
  }
}

async function main() {
  assert.deepEqual(process.argv.slice(2), ['--live'])
  assert.notEqual(markers.a, markers.b)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = () => browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } })
    const guest = await context()
    try {
      await read(await guest.newPage(), 'memories', Reason.Unauthenticated)
    } finally { await guest.close() }
    const users = { a: await login(await context(), 'a'), b: await login(await context(), 'b') }
    for (const slot of slots) await preflight(users[slot], users[other(slot)])
    console.log('通过 · 两套独立登录，个人和生图记忆双向交叉访问均拒绝，生图处于停发状态')
    // 交错切换账号，检查第二轮上下文只来自本人的会话。
    const first = { a: await submit(users.a, 1), b: await submit(users.b, 1) }
    const second = { a: await submit(users.a, 2), b: await submit(users.b, 2) }
    for (const slot of slots) await history(users[slot], first[slot], second[slot])
    console.log('通过 · 两边刷新后仅找到本人会话标记，答复一致，个人和生图记忆各使用一次，原规则未变')
  } finally {
    const closed = await Promise.allSettled(browser.contexts().flatMap(context => context.pages()).map(logout))
    await browser.close()
    if (closed.some(result => result.status === 'rejected')) {
      console.error('未确认所有测试会话已注销')
      process.exitCode = 1
    }
  }
}

main().catch((error: unknown) => {
  console.error('未通过 · ' + stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
