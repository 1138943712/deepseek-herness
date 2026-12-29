import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { portal } from '../../apps/gateway/portal.ts'

// 真实门户脚本、浏览器和下载，登录回复和聊天输入框为本地模拟。只使用合成记录。
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 }, locale: 'zh-CN' })
  const errors: string[] = []
  const outgoing: string[] = []
  let employee = 'synthetic-a'
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(5000)
  await page.route('**/*', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'GET' && path === '/portal') {
      return route.fulfill({ contentType: 'text/html', body: portal(), headers: {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
      } })
    }
    if (req.method() === 'GET' && path === '/api/v1/session') {
      return route.fulfill({ json: { code: 200, message: 'ok', data: { csrf: employee, username: employee, liveChat: false } } })
    }
    if (req.method() === 'GET' && path === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<div data-composer-card><div contenteditable="true" data-composer-input></div></div>
        <script>document.querySelector('[data-composer-input]').onpaste = e => {
          e.preventDefault()
          e.target.textContent = e.clipboardData.getData('text/plain')
        }</script>` })
    }
    outgoing.push(path)
    return route.abort()
  })
  await page.goto('http://127.0.0.1/portal')
  const field = (name: string) => page.locator('#workfile' + name)
  const editor = page.frameLocator('#workspace').locator('[data-composer-input]')
  async function load(name: string, buffer: Buffer, success = true) {
    await field('Input').setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
    if (success) await field('Result').waitFor()
    else await field('Message').filter({ hasText: /仅支持|请检查|无法|请选择|引号|格式损坏/u }).waitFor()
    assert.equal(await field('Result').isVisible(), success)
  }

  await field('Open').click()
  const data = Buffer.from('SKU,上期销量,本期销量,库存,单位成本\n001,100,80,5,2.50\n002,100,59,20,3.7\n<img src=x>,0,0,2,5\n=1+2,2,1,1,1')
  await load('样例.csv', data)
  assert.equal(await field('Table').locator('img').count(), 0)
  assert.equal(await field('Table').locator('tbody tr').count(), 4)
  assert.match(await field('Stats').innerText(), /3 条.*无法比较 1 条/u)
  await field('Drop').fill('20')
  assert.equal(await field('Result').isVisible(), false)
  await field('Apply').click()
  assert.equal(await field('Table').locator('tbody tr').count(), 3)
  await field('Drop').fill('35')
  await field('MinStock').fill('2')
  await field('MinCost').fill('40')
  await field('Apply').click()
  assert.match(await field('Stats').innerText(), /74\.0000 元/u)
  assert.equal(await field('Table').locator('tbody tr').count(), 1)
  assert.match(await field('Table').innerText(), /002/u)
  assert.doesNotMatch(await field('Prompt').innerText(), /74\.0000|库存|成本|002|样例/u)
  await field('Brief').click()
  await editor.filter({ hasText: '35.00%' }).waitFor()
  assert.match(await editor.innerText(), /分析报告/u)
  await field('Open').click()
  await field('Brief').click()
  assert.match(await field('Hint').innerText(), /清空聊天草稿/u)
  await field('MinCost').fill('1000')
  await field('Apply').click()
  assert.match(await field('Table').innerText(), /没有匹配/u)
  await field('Restore').click()
  assert.equal(await field('Table').locator('tbody tr').count(), 4)
  const copies = new Map<string, Buffer>()
  for (const key of ['Excel', 'Csv', 'Word', 'Pdf']) {
    const download = page.waitForEvent('download')
    await field(key).click()
    const item = await download
    const file = await readFile(await item.path())
    assert.ok(file.length > 60)
    copies.set(item.suggestedFilename(), file)
    if (key === 'Csv') assert.match(file.toString(), /'=1\+2/u)
  }
  assert.equal(copies.size, 4)
  for (const [name, bytes] of copies) {
    await load(name, bytes)
    assert.match(await field('Table').innerText(), /002/u)
    if (name.endsWith('docx') || name.endsWith('pdf')) {
      assert.equal(await field('Map').isVisible(), false)
      await field('Keyword').fill('降幅')
      await field('Apply').click()
      assert.match(await field('Stats').innerText(), /非空白字符/u)
      await field('Restore').click()
      await field('Ask').fill('查找包含“降幅”的段落，统计字数')
      await field('Run').click()
      assert.match(await field('Stats').innerText(), /非空白字符/u)
      assert.match(await field('Table').innerText(), /降幅/u)
      assert.doesNotMatch(await field('Prompt').innerText(), /降幅/u)
    }
  }
  await load('分组取证.csv', Buffer.from('SKU,店铺,库存,近30天销量,成本\n001,甲,1100,3,7.01\n002,甲,1200,4,5\n003,乙,1000,9,10\n001,乙,1500,2,6'))
  await field('Ask').fill('找出库存超过1000件、最近30天销量低于10件的商品，计算库存金额，按照金额降序排列，生成Excel报告。')
  await field('Run').click()
  assert.deepEqual(await field('Table').locator('tbody tr td:first-child').allTextContents(),['5','2','3'])
  assert.match(await field('Stats').innerText(),/22711\.0000 元/u)
  await field('From').fill('3')
  await field('To').fill('5')
  await field('Ask').fill('按店铺分组，汇总库存金额，按库存金额降序，检查SKU重复')
  await field('Run').click()
  assert.equal(await field('Groups').locator('tbody tr').count(),2)
  assert.match(await field('Groups').innerText(),/19000\.0000/u)
  assert.match(await field('Trace').textContent()??'',/来源序号 3 至 5/u)
  assert.doesNotMatch(await field('Prompt').innerText(),/19000|甲|乙|店铺|库存|成本|分组取证/u)
  const exportReady = page.waitForEvent('download')
  await field('Excel').click()
  const book = await readFile(await (await exportReady).path())
  await load('导出核验.xlsx',book)
  assert.deepEqual(await field('Sheet').locator('option').allTextContents(),['数据明细','分组汇总','核算依据'])
  await field('Sheet').selectOption('1')
  await field('Table').filter({hasText:'19000.0000'}).waitFor()
  await field('Sheet').selectOption('2')
  await field('Table').filter({hasText:'来源序号 3 至 5'}).waitFor()
  await load('需确认.csv', Buffer.from('库存,当前库存,本月销量,成本\n1000,2000,3,9'))
  await field('ExStock').click()
  await field('Run').click()
  assert.equal(await field('Result').isVisible(),false)
  assert.match(await field('Message').innerText(),/口径|对应的列/u)
  await field('Stock').selectOption('1')
  await field('Confirm').check()
  await field('Run').click()
  assert.match(await field('Stats').innerText(),/18000\.0000/u)
  await field('Ask').fill('把结果发给其他人')
  await field('Run').click()
  assert.equal(await field('Result').isVisible(),false)
  assert.equal(await field('Trace').textContent(),'')
  await load('退回.xls', data, false)
  await load('错误.xlsx', data, false)
  await load('空白.csv', Buffer.alloc(0), false)
  await load('损坏.csv', Buffer.from('a\n"b'), false)
  await load('加密.pdf', Buffer.from('%PDF-1.7\n/Encrypt 2 0 R\n%%EOF'), false)
  await load('分页.csv', Buffer.from('列\n' + Array.from({ length: 21 }, (_, i) => String(i)).join('\n')))
  await field('Next').click()
  assert.equal(await field('Table').locator('tbody tr').count(), 1)
  await field('Back').click()
  assert.equal(await field('Table').locator('tbody tr').count(), 20)
  await page.setViewportSize({ width: 390, height: 820 })
  assert.ok(await field('Panel').evaluate(el => el.scrollWidth <= el.clientWidth))
  await field('Clear').click()
  assert.equal(await field('Table').innerText(), '')
  await load('仅甲可见.csv', data)
  await field('Ask').fill('关键词为仅甲可见')
  await field('From').fill('2')
  await field('Run').click()
  employee = 'synthetic-b'
  await page.evaluate(() => {
    const channel = new BroadcastChannel('dsh-portal')
    channel.postMessage('login')
    channel.close()
  })
  await page.locator('#identity').filter({ hasText: employee }).waitFor()
  await field('Open').click()
  assert.equal(await field('Result').isVisible(), false)
  assert.equal(await field('Table').textContent(), '')
  assert.equal(await field('Name').textContent(), '')
  assert.equal(await field('Input').inputValue(), '')
  assert.equal(await field('Previous').textContent(), '')
  assert.equal(await field('Prompt').textContent(), '')
  assert.equal(await field('Ask').inputValue(), '')
  assert.equal(await field('From').inputValue(), '')
  assert.equal(await field('Groups').textContent(), '')
  assert.equal(await field('Trace').textContent(), '')
  assert.deepEqual(outgoing, [])
  assert.deepEqual(errors, [])
  console.log('文件分析通过。真实门户与 Chrome，模拟会话与聊天输入框，四种格式下载回读、条件重算、分页、换账号清理，零额外请求。')
} finally {
  await browser.close()
}
