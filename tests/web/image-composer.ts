/** 纯浏览器回放。可用 DSH_TEST_LEXICAL 指向上游同版本的 Lexical.prod.mjs 加测真实编辑器。 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { portal } from '../../apps/gateway/portal.ts'
import { aspectCodes } from '../../packages/contracts/image-options.ts'

const lexical = process.env.DSH_TEST_LEXICAL ? await readFile(process.env.DSH_TEST_LEXICAL) : undefined
const plain = `
  const draft = () => input.innerText
  const empty = () => input.replaceChildren()
  input.onpaste = event => {
    const text = event.clipboardData?.getData('text/plain')
    if (!text) return
    event.preventDefault()
    getSelection().getRangeAt(0).insertNode(document.createTextNode(text))
  }
`
const lexicalEditor = `
  import { createEditor, $getRoot, $getSelection, $createParagraphNode, CONTROLLED_TEXT_INSERTION_COMMAND,
    PASTE_COMMAND, COMMAND_PRIORITY_CRITICAL } from '/lexical.mjs'
  const editor = createEditor({ namespace: 'fixture', onError(error) { throw error } })
  editor.setRootElement(input)
  editor.registerCommand(CONTROLLED_TEXT_INSERTION_COMMAND, value => {
    $getSelection()?.insertText(typeof value === 'string' ? value : value.data)
    return true
  }, COMMAND_PRIORITY_CRITICAL)
  editor.registerCommand(PASTE_COMMAND, event => {
    event.preventDefault()
    $getSelection()?.insertText(event.clipboardData.getData('text/plain'))
    return true
  }, COMMAND_PRIORITY_CRITICAL)
  const draft = () => editor.getEditorState().read(() => $getRoot().getTextContent())
  const empty = () => editor.update(() => { $getRoot().clear().append($createParagraphNode()).selectEnd() })
  empty()
`
const workspace = `
  <main data-conversation-session="one">
    <div data-composer-card>
      <div data-composer-input contenteditable="true" style="min-height:30px"></div>
      <input type="file" id="nativeFile" hidden>
      <button id="model" aria-busy="false" aria-expanded="false" aria-haspopup="menu">选择模型</button>
      <button id="send" aria-busy="false">发送消息</button>
    </div>
  </main>
  <script type="module">
    const input = document.querySelector('[data-composer-input]')
    document.querySelector('#nativeFile').onchange = () => { document.body.dataset.native = 'true' }
    document.addEventListener('dragenter', () => { document.body.dataset.dragging = 'true' })
    window.addEventListener('dragend', () => { delete document.body.dataset.dragging })
    ${lexical ? lexicalEditor : plain}
    const submit = () => {
      const item = document.createElement('p')
      item.dataset.chatFlowKind = 'user'
      item.dataset.raw = item.textContent = draft()
      document.body.append(item)
      empty()
    }
    document.querySelector('#model').onclick = () => { document.body.dataset.menu = 'opened' }
    document.querySelector('#send').onclick = submit
    input.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.altKey) submit() }
  </script>
`
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(6000)
  const unexpected: string[] = []
  const ids: string[] = []
  const hold = Promise.withResolvers<void>()
  let reject = false
  let pending = false
  let loggedIn = true
  page.on('pageerror', error => unexpected.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const { origin, pathname, searchParams } = new URL(request.url())
    const json = (data: unknown) => route.fulfill({ json: { code: 200, data, message: '成功' } })
    if (origin === 'http://workspace.test') {
      if (pathname === '/portal') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: portal() })
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: workspace })
      if (pathname === '/lexical.mjs' && lexical) return route.fulfill({ contentType: 'application/javascript', body: lexical })
      if (pathname === '/api/v1/session') return json({ username: loggedIn ? 'fixture-a' : null, csrf: 'test', liveChat: true })
      if (pathname === '/api/v1/agent-receipts' && request.method() === 'GET'
        && searchParams.size === 1 && ['one', 'two'].includes(searchParams.get('sessionId') ?? '')) return json([])
      const id = /^\/api\/v1\/assets\/([1-9]\d{11})$/u.exec(pathname)?.[1]
      if (id && request.method() === 'POST') {
        assert.equal(request.headers()['x-csrf-token'], 'test')
        assert.equal(request.headers()['content-type'], 'image/png')
        const data = request.postDataBuffer()
        assert.ok(data && data.length <= 2 * 1024 * 1024)
        const meta = await sharp(data).metadata()
        assert.equal(meta.format, 'png')
        assert.ok(meta.width <= 2048 && !meta.exif)
        if (reject) return route.fulfill({ status: 403, json: { code: 40301, data: null, message: '素材无权访问' } })
        assert.ok(!ids.includes(id))
        ids.push(id)
        if (pending) await hold.promise
        return json({ assetId: id, publicId: '00000000-0000-4000-8000-' + id, byteSize: data.length,
          width: meta.width, height: meta.height, sha256: 'a'.repeat(64) })
      }
    }
    unexpected.push(pathname)
    await route.abort()
  })
  const image = await sharp({ create: { width: 3000, height: 30, channels: 3, background: '#297' } }).jpeg().toBuffer()
  const file = { name: 'test.jpeg', buffer: image, mimeType: 'image/jpeg' }
  await page.goto('http://workspace.test/portal')
  const frame = page.frameLocator('#workspace')
  const editor = frame.locator('[data-composer-input]')
  const upload = frame.locator('[data-image-upload]')
  const ratio = frame.locator('[data-image-ratio]')
  const refs = frame.locator('[data-image-ref]')
  const sent = frame.locator('[data-chat-flow-kind="user"]')
  const status = frame.locator('[data-image-composer] [role="status"]')
  const submit = frame.getByRole('button', { name: '发送消息' })
  await ratio.waitFor()
  assert.deepEqual(await ratio.locator('option').evaluateAll(items => items.map(el => el.getAttribute('value'))), ['', ...Object.keys(aspectCodes)])
  await upload.setInputFiles(file)
  await refs.first().waitFor()
  const hint = frame.locator('[data-reference-hint]')
  assert.match(await hint.innerText(), /裂变默认出 2 张/u)
  for (const kind of ['paste', 'drop']) {
    await editor.evaluate((input, { type, base64 }) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([Uint8Array.from(atob(base64), symbol => symbol.charCodeAt(0))], 'paste.jpeg', { type: 'image/jpeg' }))
      const init = { bubbles: true, cancelable: true }
      if (type === 'drop') input.dispatchEvent(new DragEvent('dragenter', { ...init, dataTransfer: transfer }))
      input.dispatchEvent(type === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: transfer })
        : new DragEvent('drop', { ...init, dataTransfer: transfer }))
    }, { type: kind, base64: image.toString('base64') })
    await refs.nth(kind === 'paste' ? 1 : 2).waitFor()
  }
  assert.equal(ids.length, 3)
  assert.match(await hint.innerText(), /每件商品.*合成/u)
  assert.equal(await frame.locator('body').getAttribute('data-dragging'), null)
  assert.ok(await frame.getByRole('button', { name: '＋ 参考图' }).isDisabled())
  assert.ok(await frame.locator('[data-image-composer]').evaluate(el => el.scrollWidth <= el.clientWidth))
  await refs.nth(1).getByTitle(/向前移动/u).click()
  await refs.nth(2).getByRole('button', { name: /移除参考图/u }).click()
  await ratio.selectOption('16:9')
  await editor.focus()
  await page.keyboard.insertText('把主图配色改成图二')
  await frame.locator('#model').click()
  assert.equal(await frame.locator('body').getAttribute('data-menu'), 'opened')
  assert.equal(await refs.count(), 2)
  assert.equal(await editor.innerText(), '把主图配色改成图二')
  await editor.press('Alt+Enter')
  assert.equal(await sent.count(), 0)
  await editor.press('Enter')
  await sent.first().waitFor()
  assert.equal(await sent.first().getAttribute('data-raw'), '【参考图 #' + ids[1] + '】【参考图 #' + ids[0] + '】【比例 16:9】把主图配色改成图二')
  assert.equal(await sent.first().textContent(), '【2 张参考图 · 16:9】把主图配色改成图二')
  assert.equal(await refs.count(), 0)
  assert.equal(await ratio.inputValue(), '')
  assert.ok(await hint.isHidden())
  await ratio.selectOption('1:1')
  await editor.focus()
  await page.keyboard.insertText('画一幅夜景')
  await submit.click()
  await sent.nth(1).waitFor()
  assert.equal(await sent.nth(1).getAttribute('data-raw'), '【比例 1:1】画一幅夜景')
  await editor.focus()
  await page.keyboard.insertText('正常聊天')
  reject = true
  await frame.locator('#nativeFile').setInputFiles(file)
  await status.filter({ hasText: '素材无权访问' }).waitFor()
  assert.equal(await frame.locator('body').getAttribute('data-native'), null)
  await submit.click()
  assert.equal(await sent.count(), 2)
  await frame.getByRole('button', { name: '清除提示' }).click()
  await submit.click()
  assert.equal(await sent.nth(2).getAttribute('data-raw'), '正常聊天')

  // 无参考图时将整批原文一次交给工作区，前端不按换行自行拆发。
  const batch = '批量生图：\n1. 夜空中的纸飞机\n2. 夕阳下的帆船'
  await editor.focus()
  await page.keyboard.insertText(batch)
  await submit.click()
  await sent.nth(3).waitFor()
  assert.equal((await sent.nth(3).getAttribute('data-raw'))?.replace(/\n+/gu, '\n'), batch)
  assert.equal(await sent.count(), 4)

  reject = false
  pending = true
  await ratio.selectOption('9:16')
  const posted = page.waitForRequest('**/api/v1/assets/*')
  await upload.setInputFiles(file)
  await posted
  await editor.focus()
  await page.keyboard.insertText('不要发送')
  await submit.click()
  assert.equal(await sent.count(), 4)
  await frame.locator('main').evaluate(el => el.setAttribute('data-conversation-session', 'two'))
  hold.resolve()
  await frame.locator('[data-image-composer] button:enabled').first().waitFor()
  assert.equal(await ratio.inputValue(), '')
  assert.equal(await refs.count(), 0)
  loggedIn = false
  await page.evaluate(() => new BroadcastChannel('dsh-portal').postMessage('logout'))
  await page.locator('#login').waitFor()
  assert.equal(await page.locator('#workspace').count(), 0)
  assert.deepEqual(unexpected, [])
  console.log('聊天选图、粘贴拖放、PNG 归一化、调整顺序、比例、回车与点击、拒绝上传、切换对话及退出清理通过', lexical ? 'Lexical' : 'DOM')
} finally {
  await browser.close()
}
