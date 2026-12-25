/**
 * 第四阶段本机验收。只接受一个显式参数，普通测试命令不运行此脚本。
 * --mock 使用模拟模式，--live-a 和 --live-b 各最多发一条真实指令。
 * --recheck-mock 和 --recheck-live 不发送任何消息，仅在停发状态访问已有任务。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import sharp from 'sharp'
import { credentials } from '../../scripts/enterprise.ts'
import { live, pilotBatch, sql } from '../../scripts/pilot-backup.ts'
import { isAsset } from '../../packages/contracts/assets.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage, imageModel, isImageTask, type ImageTask } from '../../packages/contracts/image.ts'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { fields, isMemory, type Reference } from '../../packages/contracts/memory.ts'
import { pilotOrigin, portalUrl } from '../../packages/contracts/session.ts'

const slots = ['a', 'b'] as const
type Slot = typeof slots[number]
interface User { slot: Slot; page: Page; background: Reference }
const samples = {
  a: { order: '清单先给汇总', color: '浅灰背景', instruction: '生成一张白色水杯主图' },
  b: { order: '清单先列明细', color: '暖白背景',
    instruction: '保留杯身颜色和把手形状，换个背景生成一张主图' },
}
const output = '.local/phase4'
const option = process.argv[2]
const invokeLive = option === '--live-a' || option === '--live-b'
const verifyOnly = option === '--recheck-mock' || option === '--recheck-live'
const expected = invokeLive || option === '--recheck-live' ? ImageMode.Live : ImageMode.Mock
const label = expected === ImageMode.Live ? 'live' : 'mock'
const editor = '[data-composer-input][contenteditable="true"]'
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const short = (task: ImageTask) => task.taskId.slice(0, 8)
let stage = '核对运行参数'

async function read(user: Pick<User, 'page'>, path: string, refused = false) {
  const response = await user.page.request.get(pilotOrigin + '/api/v1/' + path, {
    maxRetries: 0, maxRedirects: 0, timeout: 10_000,
  })
  try {
    assert.equal(response.status(), refused ? 404 : 200)
    assert.match(response.headers()['cache-control'] ?? '', /\bno-store\b/u)
    assert.ok(response.headers()['x-request-id'])
    if (!refused && path.startsWith('files/')) {
      assert.match(response.headers()['content-type'] ?? '', /^image\/png\b/u)
      return await response.body()
    }
    const body: unknown = await response.json()
    assert.ok(fields(body, ['code', 'data', 'message']) && typeof body.message === 'string' && body.message.trim())
    assert.equal(body.code, refused ? Reason.NotFound : 200)
    if (refused) {
      assert.equal(body.data, null)
      assert.equal(body.message, '找不到该内容')
    }
    return body.data
  } finally {
    await response.dispose()
  }
}

async function guard(user: User) {
  stage = user.slot + ' 检查服务端实际执行模式'
  const mode = await read(user, 'image-tasks/mode')
  assert.ok(fields(mode, ['executionModeCode']))
  assert.equal(mode.executionModeCode, invokeLive ? ImageMode.Live : ImageMode.Mock)
}

async function login(context: BrowserContext, slot: Slot): Promise<User> {
  stage = slot + ' 登录工作区'
  const page = await context.newPage()
  const sample = samples[slot]
  page.setDefaultTimeout(20_000)
  await page.goto(portalUrl)
  const account = credentials(slot)
  await page.locator('#username').fill(account.username)
  await page.locator('#password').fill(account.password)
  await page.locator('#login').click()
  if (option === '--mock') await page.locator('#chat-mode').filter({ hasText: '本地模拟对话' }).waitFor({timeout: 5000})
  const frame = page.frameLocator('iframe#workspace')
  await frame.locator(editor).first().waitFor()
  assert.equal(await page.locator('#identity').textContent(), account.username)
  const next = frame.getByText('继续', { exact: true }).first()
  if (await next.isVisible()) await next.click()

  stage = slot + ' 核对既有个人记忆和生图偏好'
  const result = await read({ page }, 'memories?pageSize=100&pageNum=1')
  assert.ok(fields(result, ['pageNum', 'pageSize', 'list', 'total']))
  assert.ok(Array.isArray(result.list) && result.list.every(isMemory) && result.total === result.list.length)
  const active = result.list.filter(item => item.statusCode === MemoryStatus.Active)
  const image = active.filter(item => item.kindCode === MemoryKind.Image && item.topicCode === MemoryTopic.Background
    && item.category === '水杯' && item.purpose === '主图' && !item.shop && !item.platform && !item.product)
  assert.equal(image.length, 1)
  assert.equal(image[0].ruleText, sample.color)
  assert.ok(active.some(item => item.kindCode === MemoryKind.Personal && item.topicCode === MemoryTopic.Order &&
    item.ruleText === sample.order))
  const { memoryId, versionNo } = image[0]
  return { slot, page, background: { memoryId, versionNo } }
}

async function tasks(user: User) {
  stage = user.slot + ' 只读核对已有任务和分页'
  const rows: ImageTask[] = []
  let cursor = ''
  const seen = new Set<string>()
  do {
    assert.ok(!seen.has(cursor) && seen.size < 100)
    seen.add(cursor)
    const page = await read(user, 'image-tasks' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''))
    assert.ok(fields(page, ['items', 'nextCursor']) && Array.isArray(page.items) && page.items.every(isImageTask))
    rows.push(...page.items)
    assert.ok(page.nextCursor === null || typeof page.nextCursor === 'string' && page.nextCursor)
    cursor = page.nextCursor ?? ''
  } while (cursor)
  assert.equal(new Set(rows.map(row => row.taskId)).size, rows.length)
  return rows
}

async function chooseReference(user: User) {
  stage = 'b 选中本人参考素材'
  const { page } = user
  await page.locator('#files').click()
  const item = page.locator('#list > li[data-asset-id="8412"]')
  for (let i = 0; i < 20; i++) {
    await page.locator('#list > li').first().waitFor()
    if (await item.count()) break
    await page.locator('#next:enabled').click()
  }
  await item.locator('img[src^="blob:"]').waitFor()
  await item.locator('[data-action=reference]').click()
  const note = page.locator('#fileNote').filter({ hasText: '【参考图 #8412】' })
  await note.waitFor()
  const prefix = (await note.innerText()).match(/【参考图 #[0-9]+】/u)?.[0]
  assert.equal(prefix, '【参考图 #8412】')
  await page.locator('#close').click()
  return prefix
}

async function chat(user: User, text: string, check?: () => Promise<void>) {
  assert.ok(!verifyOnly)
  const { page, slot } = user
  stage = slot + ' 打开官方 Web 新会话'
  const frame = page.frameLocator('iframe#workspace')
  await frame.getByText('新会话', { exact: true }).first().click()
  await frame.getByText('探索未至之境', { exact: true }).waitFor()
  const flow = frame.locator('[data-chat-flow]')
  assert.equal(await flow.locator('[data-turn-tail]').count(), 0)
  await frame.locator(editor).first().fill(text)
  const send = frame.getByRole('button', { name: '发送消息', exact: true })
  await send.waitFor()
  assert.ok(await send.isEnabled())
  await guard(user)
  if (check) await check()
  // 写操作只点击一次。即使浏览器随后断开也禁止重发，回到只读任务列表核对。
  stage = slot + ' 已进入一次性发送，超时或异常请仅查原任务'
  await send.click()
  await flow.locator('[data-turn-tail]').last().waitFor({ timeout: 50_000 })
  return flow.locator('[data-chat-flow-kind="assistant-step"]')
}

async function noSubmission(user: User, input: string, pattern: RegExp) {
  assert.equal(option, '--mock')
  const before = await tasks(user)
  const output = await chat(user, input)
  stage = user.slot + ' 模拟预检，确认未创建任务'
  await output.getByText(pattern).first().waitFor()
  const after = await tasks(user)
  assert.deepEqual(after.map(item => item.taskId), before.map(item => item.taskId))
}

async function waitForTask(user: User, id: string) {
  const deadline = Date.now() + 480_000
  let prior = ''
  for (;;) {
    stage = user.slot + ' 查询本地原单'
    const task = await read(user, 'image-tasks/' + id)
    assert.ok(isImageTask(task))
    assert.equal(task.taskId, id)
    assert.equal(task.executionModeCode, expected)
    assert.equal(task.inputTypeCode, user.slot === 'a' ? ImageInputType.Text : ImageInputType.Reference)
    const current = [task.stageCode, task.resultCode, task.progress, task.failureCode].join('/')
    if (current !== prior) console.log(label, user.slot, short(task), '阶段/结果/进度/原因', current)
    prior = current
    stage = user.slot + ' 未确认成功，停止并核对原单'
    assert.equal(task.frozenAt, null)
    assert.notEqual(task.resultCode, ImageResult.Unknown)
    if (task.stageCode === ImageStage.Finished) {
      assert.equal(task.resultCode, ImageResult.Success)
      assert.ok(task.assetId && task.publicId)
      assert.equal(task.modelId, imageModel)
      stage = user.slot + ' 检查实际采用的记忆编号与版本'
      assert.deepEqual(task.memoryRefs, [user.background])
      return task
    }
    assert.ok(Date.now() < deadline)
    await delay(Math.min(3500, Math.max(0, deadline - Date.now())))
  }
}

async function run(user: User) {
  const { slot } = user
  const before = await tasks(user)
  const existing = before.filter(task => task.executionModeCode === expected)
  if (verifyOnly) {
    stage = slot + ' 只读查找此前任务'
    assert.ok(existing.length)
    if (expected === ImageMode.Live) {
      // 允许后续自助生图存在。只取原验收批次，避免下载或覆盖成最新任务的文件。
      const id = sql(live, `SELECT task_id FROM app.image_attempt
        WHERE employee_id=${slot === 'a' ? 101 : 102} AND batch_id='${pilotBatch}'`)
      assert.ok(existing.some(task => task.taskId === id))
      return waitForTask(user, id)
    }
    return waitForTask(user, existing[0].taskId)
  }
  if (invokeLive) {
    assert.equal(option, '--live-' + slot)
    assert.equal(existing.length, 0)
  }
  const text = (slot === 'b' ? await chooseReference(user) : '') + samples[slot].instruction
  const answer = await chat(user, text, async () => {
    if (!invokeLive) return
    const now = await tasks(user)
    stage = slot + ' 检查真实任务和本地一次性发送标记'
    assert.equal(now.filter(task => task.executionModeCode === ImageMode.Live).length, 0)
    await guard(user)
    await writeFile(output + '/browser-live-' + slot + '.sent', new Date().toISOString() + '\n',
      { flag: 'wx', mode: 0o600 })
  })
  stage = slot + ' 核对唯一新任务与对话中返回的链接'
  const after = await tasks(user)
  const added = after.filter(task => !before.some(old => old.taskId === task.taskId))
  stage = slot + ' 检查恰有一条新增任务'
  assert.equal(added.length, 1)
  const task = added[0]
  assert.equal(task.executionModeCode, expected)
  stage = slot + ' 核对官方 Web 回执'
  const link = answer.getByRole('link', { name: '查看进度和成品' }).first()
  await link.waitFor()
  assert.equal(await link.getAttribute('href'), portalUrl + '#image-' + task.taskId)
  assert.ok(!(await answer.innerText()).includes(task.taskId))
  const inline = answer.locator('[data-image-task="' + task.taskId + '"]')
  const status = inline.getByRole('status')
  await status.waitFor()
  assert.doesNotMatch(await status.innerText(), /生成图片 · 0%/u)
  const completed = await waitForTask(user, task.taskId)
  const image = inline.locator('img[src^="blob:"]')
  await image.waitFor({ timeout: 15000 })
  assert.ok(await image.evaluate(node => node instanceof HTMLImageElement && node.naturalWidth > 0))
  assert.equal(await inline.evaluate(node => node.getAnimations({ subtree: true }).length), 0)
  assert.equal(await user.page.locator('#imagePanel').isVisible(), false)
  return completed
}

async function owned(user: User, task: ImageTask) {
  const { page, slot } = user
  stage = slot + ' 核对本人成品索引及文件摘要'
  const asset = await read(user, 'assets/' + task.assetId)
  assert.ok(isAsset(asset))
  assert.equal(asset.publicId, task.publicId)
  assert.equal(asset.assetId, task.assetId)
  const path = 'files/' + task.publicId
  const bytes = await read(user, path + '/download')
  assert.ok(Buffer.isBuffer(bytes))
  assert.equal(digest(bytes), asset.sha256)
  assert.equal(bytes.length, asset.byteSize)
  const meta = await sharp(bytes, { failOn: 'warning' }).metadata()
  assert.equal(meta.format, 'png')
  assert.equal(meta.width, asset.width)
  assert.equal(meta.height, asset.height)
  const file = output + '/' + label + '-' + slot
  if (verifyOnly) {
    const prior = await readFile(file + '.png').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    })
    if (prior) assert.equal(digest(prior), asset.sha256)
    else console.log('缺少此前本机副本，只核对数据库摘要和当前下载', slot)
  }
  await writeFile(file + '.png', bytes, { mode: 0o600 })
  stage = slot + ' 通过深链预览和浏览器下载成品'
  await page.goto(portalUrl + '#image-' + task.taskId)
  const panel = page.locator('#imagePanel[open]')
  const row = panel.locator('li[data-task-id="' + task.taskId + '"]')
  await row.locator('[data-action=preview]').click()
  await page.locator('#imagePreview[open] #imageFull[src^="blob:"]').waitFor()
  await page.locator('#imageFull').evaluate(async img => {
    if (!(img instanceof HTMLImageElement)) throw Error('未找到预览')
    await img.decode()
    if (!img.naturalWidth || !img.naturalHeight) throw Error('成品不可读')
  })
  await page.locator('#imagePreviewClose').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'), row.locator('[data-action=download]').click(),
  ])
  assert.equal(digest(await readFile(await download.path())), asset.sha256)
  await download.delete()
  const mask = [row.locator('details div'), row.locator('.state')]
  await writeFile(file + '-panel.png', await panel.screenshot({ mask, maskColor: '#eef3fb' }), { mode: 0o600 })
  await page.locator('#imageClose').click()
  console.log('本人预览和两种下载通过', label, slot, short(task), asset.width + '×' + asset.height,
    asset.byteSize, asset.sha256.slice(0, 12), '匹配本人记忆版本', user.background.versionNo)
  return asset
}

async function cross(other: User, task: ImageTask) {
  const list = await tasks(other)
  stage = other.slot + ' 核对跨账号详情、素材、缩略图、预览及下载均拒绝'
  assert.ok(!list.some(item => item.taskId === task.taskId))
  for (const resource of ['image-tasks/' + task.taskId, 'assets/' + task.assetId,
    ...['thumbnail', 'preview', 'download'].map(action => 'files/' + task.publicId + '/' + action)]) {
    await read(other, resource, true)
  }
  console.log('跨账号任务、素材和三个文件端点均为 404', other.slot)
}

async function logout(page: Page) {
  if (await page.locator('#imagePreview').isVisible()) await page.locator('#imagePreviewClose').click()
  if (await page.locator('#imagePanel').isVisible()) await page.locator('#imageClose').click()
  if (await page.locator('#drawer').isVisible()) await page.locator('#close').click()
  if (await page.locator('#logout').isVisible()) {
    await page.locator('#logout').click()
    await page.locator('#login').waitFor()
    assert.equal(await page.locator('#imageList > li').count(), 0)
    assert.equal(await page.locator('#imageFull').getAttribute('src'), null)
  }
}

async function main() {
  assert.ok(process.argv.length === 3 && (invokeLive || verifyOnly || option === '--mock'))
  await mkdir(output, { recursive: true, mode: 0o700 })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = () => browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } })
    try {
      const users = { a: await login(await context(), 'a'), b: await login(await context(), 'b') }
      for (const slot of slots) await guard(users[slot])
      stage = 'B 独有的参考图必须可下载，A 无权读取素材及其文件'
      const reference = await read(users.b, 'assets/8412')
      assert.ok(isAsset(reference) && reference.assetId === '8412')
      const resource = 'files/' + reference.publicId + '/'
      const original = await read(users.b, resource + 'download')
      assert.ok(Buffer.isBuffer(original))
      assert.equal(digest(original), reference.sha256)
      await read(users.a, 'assets/8412', true)
      for (const action of ['thumbnail', 'preview', 'download']) {
        await read(users.a, resource + action, true)
      }
      console.log('B 的参考图下载摘要一致，A 读取素材和三个文件端点均为 404')
      if (option === '--mock') {
        await noSubmission(users.a, '请只润色“生成一张白色水杯主图”这句提示词', /本地模拟对话完成/u)
        for (const slot of slots) {
          const id = slot === 'a' ? '814' : '813'
          await read(users[slot], 'assets/' + id, true)
          await noSubmission(users[slot], '【参考图 #' + id + '】' + samples.b.instruction, /找不到该内容/u)
        }
        console.log('模拟预检通过 · 润色提示词和跨账号引用不登记任务')
      }
      if (invokeLive) {
        const a = (await tasks(users.a)).filter(task => task.executionModeCode === ImageMode.Live)
        const b = (await tasks(users.b)).filter(task => task.executionModeCode === ImageMode.Live)
        stage = '真实验收批次与原单复核'
        assert.equal(b.length, 0)
        assert.equal(a.length, option === '--live-b' ? 1 : 0)
        if (a.length) assert.equal(a[0].resultCode, ImageResult.Success)
        const user = option === '--live-a' ? users.a : users.b
        await owned(user, await run(user))
      } else {
        const a = await run(users.a)
        const first = await owned(users.a, a)
        await cross(users.b, a)
        const b = await run(users.b)
        const second = await owned(users.b, b)
        await cross(users.a, b)
        assert.notEqual(first.sha256, second.sha256)
        assert.notEqual(first.publicId, second.publicId)
      }
    } finally {
      const results = await Promise.allSettled(browser.contexts().flatMap(context => context.pages()).map(logout))
      if (results.some(r => r.status === 'rejected')) {
        console.error('部分测试会话未能确认退出')
        process.exitCode = 1
      }
    }
  } finally {
    await browser.close()
  }
}

// 不打印断言、错误原文、凭据、消息、访问链接或服务商原单。
main().catch((error: unknown) => {
  console.error('未通过 ·', stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
