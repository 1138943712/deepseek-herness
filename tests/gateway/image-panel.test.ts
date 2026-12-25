import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { imageCodes, imageMarkup, mountImagePanel } from '../../apps/gateway/image-panel.ts'
import { parseImageIntent } from '../../packages/contracts/image-intent.ts'
import { ImageMode } from '../../packages/contracts/image.ts'
import { record } from '../../packages/contracts/memory.ts'

// 与入口一样按独立脚本执行。只提供内存中的只读响应和剪贴板，测试不依赖浏览器、登录态或密钥。
class Option {
  text: string
  value: string
  constructor(text: string, value: string) { this.text = text; this.value = value }
}
class Control {
  open = false
  hidden = false
  disabled = false
  textContent = ''
  value = ''
  options: Option[] = []
  classList = { toggle() {} }
  setAttribute() {}
  getAttribute() { return null }
  removeAttribute() {}
  close() { this.open = false }
  showModal() { this.open = true }
  querySelectorAll() { return [] }
  replaceChildren(...rows: Option[]) { this.options = rows }
  append(...rows: Option[]) { this.options.push(...rows) }
  add(row: Option) { this.append(row) }
  onclick?: () => unknown
  ontoggle?: () => unknown
  onchange?: () => unknown
}

function fixture() {
  const nodes = new Map<string, Control>()
  function get(id: string) {
    const item = nodes.get(id) ?? new Control()
    nodes.set(id, item)
    return item
  }
  get('imageTextPrompt').textContent = imageMarkup.match(/id="imageTextPrompt">([^<]+)/u)?.[1] ?? ''
  get('imageScenePrompt').textContent = imageMarkup.match(/id="imageScenePrompt">([^<]+)/u)?.[1] ?? ''
  const copies: string[] = []
  const calls: string[] = []
  const responses: Record<string, unknown> = {
    'image-tasks': { items: [], nextCursor: null },
    'image-tasks/mode': { executionModeCode: ImageMode.Live },
  }
  async function request(path: string, init?: RequestInit) {
    calls.push((init?.method ?? 'GET') + ' ' + path)
    return responses[path]
  }
  runInNewContext('(' + mountImagePanel.toString() + ')(api, codes).start()', {
    api: { get, record, request, message: String, copyText: (text: string) => copies.push(text) }, codes: imageCodes,
    HTMLElement: Control, HTMLButtonElement: Control, HTMLDialogElement: Control, HTMLImageElement: Control,
    HTMLDetailsElement: Control, HTMLSelectElement: Control, Option, location: { hash: '' },
    window: { addEventListener() {}, clearTimeout() {} },
  })
  get('images').onclick?.()
  return { get, copies, calls, responses }
}

test('真实生图隐藏提示栏，复制绘画、商品图与参考图例句只发只读请求，关闭即清空选择', async () => {
  const { get, copies, calls, responses } = fixture()
  await tick()
  assert.equal(get('imageHelp').hidden, true)
  assert.equal(get('imageMode').textContent, '')
  assert.equal(get('imageCost').textContent, '')
  await get('imageTextCopy').onclick?.()
  assert.deepEqual(parseImageIntent(copies[0]), { instruction: '生成一张白色水杯主图', referenceAssetIds: [] })
  await get('imageSceneCopy').onclick?.()
  assert.deepEqual(parseImageIntent(copies[1]), { instruction: '帮我画一只橘猫', referenceAssetIds: [] })
  const item = { assetId: '467', byteSize: imageCodes.referenceBytes, width: 32, height: 48 }
  const list = [item, { ...item, assetId: '468', byteSize: item.byteSize + 1 }]
  responses['assets?pageNum=1&pageSize=100'] = { list, pageNum: 1, pageSize: 100, total: 2 }
  get('imageReference').open = true
  get('imageReference').ontoggle?.()
  await tick()
  const select = get('imageAsset')
  assert.deepEqual(select.options.map(row => row.value), ['', '467'])
  assert.equal(get('imageWithAsset').hidden, true)
  select.value = item.assetId
  select.onchange?.()
  await get('imageReferenceCopy').onclick?.()
  assert.deepEqual(parseImageIntent(copies[2]), { instruction: '用这张图生成一张商品主图', referenceAssetIds: ['467'] })
  assert.deepEqual(calls, ['GET image-tasks/mode', 'GET image-tasks', 'GET assets?pageNum=1&pageSize=100'])
  get('imageClose').onclick?.()
  assert.equal(get('imageReferencePrompt').textContent, '')
  assert.equal(select.options.length, 0)
  responses['image-tasks/mode'] = { executionModeCode: ImageMode.Mock }
  get('images').onclick?.()
  await tick()
  assert.match(get('imageMode').textContent, /模拟生图/)
  assert.equal(get('imageHelp').hidden, false)
  assert.match(get('imageCost').textContent, /不产生生图费用/)
})

test('异常模式禁止复制且不阻塞任务，关闭后忽略旧模式回执', async () => {
  const { get, copies, responses } = fixture()
  await tick()
  const stale = Promise.withResolvers<unknown>()
  responses['image-tasks/mode'] = stale.promise
  get('imageRefresh').onclick?.()
  assert.equal(get('imageExamples').hidden, true)
  get('imageClose').onclick?.()
  responses['image-tasks/mode'] = { executionModeCode: '20' }
  get('images').onclick?.()
  await tick()
  stale.resolve({ executionModeCode: ImageMode.Live })
  await tick()
  assert.match(get('imageMode').textContent, /未能确认/)
  assert.equal(get('imageHelp').hidden, false)
  assert.match(get('imageNotice').textContent, /暂无生图任务/)
  await get('imageTextCopy').onclick?.()
  await get('imageSceneCopy').onclick?.()
  assert.equal(copies.length, 0)
})
