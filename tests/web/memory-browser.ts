import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { fields, isMemory, type Memory } from '../../packages/contracts/memory.ts'
import { credentials } from '../../scripts/enterprise.ts'
import { parseImageIntent } from '../../packages/contracts/image-intent.ts'

const slots = ['a', 'b'] as const
type Slot = typeof slots[number]
const origins = { a: 'http://127.0.0.1:18681', b: 'http://localhost:18682' }
const examples = {
  a: { input: '以后水杯主图用浅灰背景，清单先给汇总', background: '浅灰背景', order: '清单先给汇总' },
  b: { input: '以后水杯主图用暖白背景，清单先列明细', background: '暖白背景', order: '清单先列明细' },
}
const recall = '请整理水杯主图清单'
const temporary = '这次生成水杯主图用蓝色背景'
const prefix = '本地模拟对话完成。动态上下文检查通过，工具检查通过，本轮收到 0 张图片。'
const composer = '[data-composer-input][contenteditable="true"]'
const recheck = process.argv.includes('--recheck')
const resume = process.argv.includes('--resume')
let stage = '启动独立 Chrome'

async function login(context: BrowserContext, slot: Slot) {
  stage = slot + ' 登录本机测试工作区'
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(origins[slot] + '/portal')
  const account = credentials(slot)
  await page.locator('#username').fill(account.username)
  await page.locator('#password').fill(account.password)
  await page.locator('#login').click()
  await page.locator('#chat-mode').filter({ hasText: '本地模拟对话' }).waitFor({timeout: 5000})
  const frame = page.frameLocator('iframe#workspace')
  await frame.locator(composer).first().waitFor()
  assert.equal(page.url(), origins[slot] + '/portal')
  assert.equal(await page.locator('#identity').textContent(), account.username)
  const next = frame.getByText('继续', { exact: true }).first()
  if (await next.isVisible()) await next.click()
  return page
}

async function list(page: Page, slot: Slot, deadline: number) {
  const result: Memory[] = []
  let total: number | undefined
  for (let number = 1; total === undefined || result.length < total; number++) {
    const remaining = deadline - Date.now()
    assert.ok(remaining > 0)
    const response = await page.request.get(origins[slot] + '/api/v1/memories?pageSize=100&pageNum=' + number,
      { maxRedirects: 0, maxRetries: 0, timeout: Math.min(remaining, 10_000) })
    try {
      assert.equal(response.status(), 200)
      const payload: unknown = await response.json()
      assert.ok(fields(payload, ['code', 'data', 'message']) && payload.code === 200)
      assert.ok(fields(payload.data, ['list', 'total', 'pageNum', 'pageSize']))
      const data = payload.data
      assert.equal(data.pageNum, number)
      assert.equal(data.pageSize, 100)
      assert.ok(typeof data.total === 'number' && Number.isSafeInteger(data.total) && data.total >= 0)
      total ??= data.total
      assert.equal(data.total, total)
      assert.ok(Array.isArray(data.list) && data.list.every(isMemory))
      assert.equal(data.list.length, Math.min(100, total - result.length))
      result.push(...data.list)
    } finally {
      await response.dispose()
    }
  }
  return result
}

function isBackground(item: Memory) {
  return item.kindCode === MemoryKind.Image && item.topicCode === MemoryTopic.Background &&
    item.category === '水杯' && item.purpose === '主图' && !item.shop && !item.platform && !item.product
}
function isOrder(item: Memory) {
  return item.kindCode === MemoryKind.Personal && item.topicCode === MemoryTopic.Order
}

async function preflight(page: Page, slot: Slot) {
  stage = slot + ' 核对既有规则，已有同范围记忆时禁止写入'
  const before = await list(page, slot, Date.now() + 20_000)
  // 停用和待观察版本也属于已有记忆，提交新偏好可能改变其状态，因此同样避开。
  const found=before.filter(item=>isOrder(item)||isBackground(item))
  if(!resume) assert.equal(found.length,0)
  for (const row of found) {
    assert.equal(row.statusCode,MemoryStatus.Active)
    assert.equal(row.versionNo,1)
    assert.equal(row.ruleText,isOrder(row)?examples[slot].order:examples[slot].background)
  }
  return found
}

async function chat(page: Page, slot: Slot, text: string) {
  const frame = page.frameLocator('iframe#workspace')
  await frame.getByText('新会话', { exact: true }).first().click()
  await frame.getByText('探索未至之境', { exact: true }).waitFor()
  const flow = frame.locator('[data-chat-flow]')
  assert.equal(await flow.getByText(prefix).count(), 0)
  await frame.locator(composer).first().fill(text)
  await frame.getByRole('button', { name: '发送消息', exact: true }).click()
  // 仅核对当前新会话的最终助手回答，避开侧栏标题和工具结果。
  const answer = flow.locator('[data-chat-flow-kind="assistant-step"]').getByText(prefix)
  await answer.waitFor({ timeout: 50_000 })
  await flow.locator('[data-turn-tail]').last().waitFor()
  assert.equal(await page.locator('#identity').textContent(), credentials(slot).username)
  const reply = (await answer.innerText()).trim()
  assert.ok(reply.startsWith(prefix))
  return reply
}

async function waitForSaved(page: Page, slot: Slot, queued: boolean) {
  const deadline = Date.now() + 50_000
  const expected = examples[slot]
  for (;;) {
    const rows = await list(page, slot, deadline)
    const background = rows.find(isBackground)
    const order = rows.find(isOrder)
    if (background && order) {
      assert.equal(background.ruleText, expected.background)
      assert.equal(order.ruleText, expected.order)
      for (const item of [background, order]) {
        assert.equal(item.statusCode, MemoryStatus.Active)
        assert.equal(item.versionNo, 1)
      }
      assert.notEqual(background.memoryId, order.memoryId)
      return { background, order }
    }
    assert.ok(queued && Date.now() < deadline)
    // 只读轮询，不重复发送对话或保存原话。
    await delay(Math.min(1000, Math.max(0, deadline - Date.now())))
  }
}

async function checkPanel(page: Page, background: Memory, order: Memory) {
  const ready = page.locator('#memoryPanel[aria-busy="false"]')
  const row = (item: Memory) => page.locator('#memoryList > li[data-memory-id="' + item.memoryId + '"]')
  async function check(item: Memory) {
    const visible = row(item)
    await visible.waitFor()
    assert.equal(await visible.locator('h3').innerText(), item.ruleText)
    assert.equal(await visible.locator('.badge').innerText(), '生效')
    const detail = await visible.innerText()
    assert.ok(detail.includes('第 ' + item.versionNo + ' 版') && detail.includes('使用 ' + item.useCount + ' 次'))
  }
  await page.locator('#memories').click()
  await ready.waitFor()
  await check(background)
  await check(order)
  assert.match(await row(background).innerText(), /水杯.*主图/)
  for (const [id, own, excluded] of [['memoryPersonal', order, background], ['memoryImage', background, order]] as const) {
    await page.locator('#' + id).click()
    await ready.locator('#' + id + '[aria-pressed="true"]').waitFor()
    await check(own)
    assert.equal(await row(excluded).count(), 0)
  }
  await page.locator('#memoryClose').click()
  await page.locator('#memoryPanel').waitFor({ state: 'hidden' })
}

async function teach(page: Page, slot: Slot, existing:Memory[]) {
  stage = slot + ' 从官方对话输入本人偏好'
  const missing=2-existing.length
  let queued=false
  if(missing>0) {
    const sample=examples[slot]
    const input=missing===2 ? sample.input : existing.some(isOrder) ?
      '以后水杯主图用'+sample.background : '以后'+sample.order
    const reply=await chat(page,slot,input)
    queued=reply.includes('正在整理 '+missing+' 项记忆')
    assert.ok(queued || reply.includes('已保存 '+missing+' 项记忆'))
  }
  stage = slot + ' 等待两项偏好实际入库'
  const { background, order } = await waitForSaved(page, slot, queued)
  stage = slot + ' 通过记忆面板核对生效状态、范围及筛选'
  await checkPanel(page, background, order)
}

async function verify(page: Page, slot: Slot) {
  stage = slot + ' 新会话召回本人背景和清单规则'
  assert.equal(parseImageIntent(recall), undefined, '记忆复查不得产生生图意图')
  const own = examples[slot]
  const other = examples[slot === 'a' ? 'b' : 'a']
  const reply = await chat(page, slot, recall)
  assert.ok(reply.includes('本轮采用') && reply.includes(own.background) && reply.includes(own.order))
  assert.ok(!reply.includes(other.background) && !reply.includes(other.order))
}

async function override(page: Page, slot: Slot) {
  stage = slot + ' 新会话临时指定蓝色背景'
  const reply = await chat(page, slot, temporary)
  assert.ok(!reply.includes('浅灰') && !reply.includes('暖白'))
  assert.ok(!reply.includes('已保存') && !reply.includes('正在整理'))
  stage = slot + ' 核对临时要求未替换原偏好'
  await waitForSaved(page, slot, false)
}

async function logout(page: Page) {
  if (await page.locator('#memoryPanel').isVisible()) await page.locator('#memoryClose').click()
  if (await page.locator('#logout').isVisible()) {
    await page.locator('#logout').click()
    await page.locator('#login').waitFor()
    assert.equal(await page.locator('#memoryList > li').count(), 0)
  }
}

async function main() {
  assert.ok(process.argv.slice(2).every(arg => arg === '--recheck' || arg === '--resume') && !(resume && recheck))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } })
    try {
      const pages = { a: await login(context, 'a'), b: await login(context, 'b') }
      if (!recheck) {
        // 必须先把两边都查完，避免发现 B 已有规则时已经改了 A。
        const prior={a:await preflight(pages.a,'a'),b:await preflight(pages.b,'b')}
        for (const slot of slots) await teach(pages[slot], slot, prior[slot])
        console.log('通过 · 两边从对话分别保存两项偏好，面板状态与个人、生图筛选正确')
      }
      for (const slot of slots) await verify(pages[slot], slot)
      console.log('通过 · 两个新会话的本地模拟回复各自采用本人规则，未混入对方偏好')
      if (!recheck) {
        for (const slot of slots) await override(pages[slot], slot)
        console.log('通过 · 临时背景覆盖仅影响本轮，两套合成记忆已保留供重启复查')
      }
    } finally {
      const results = await Promise.allSettled(context.pages().map(logout))
      if (results.some(result => result.status === 'rejected')) {
        console.error('未确认所有浏览器测试会话都已退出')
        process.exitCode = 1
      }
      await context.close()
    }
  } finally {
    await browser.close()
  }
}

// 不打印任何原话、浏览器导航、请求参数、登录凭据或断言详情。
main().catch((error: unknown) => {
  console.error('未通过 · ' + stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
