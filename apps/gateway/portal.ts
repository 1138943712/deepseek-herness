import { projectButton, projectMount, projectStyle, type ProjectPanel } from './work-project-panel.ts'
import { workPanelStyle, workMarkup, workButton, workLabels, mountWorkPanel } from './work-panel.ts'
import { workfileStyle, workfileMarkup, workfileButton, workfileMount } from './workfile-panel.ts'
import { memoryCodes, memoryMarkup, memoryStyle, mountMemoryPanel } from './memory-panel.ts'
import { imageCodes, imageMarkup, imageStyle, mountImagePanel } from './image-panel.ts'
import { mountImageComposer } from './image-composer.ts'
import { imageMetricsStyle, mountImageMetrics } from './image-metrics.ts'
import { ImageQuality } from '../../packages/contracts/image-quality.ts'
import { aspectCodes, maxReferences } from '../../packages/contracts/image-options.ts'
import { isImageVersions } from '../../packages/contracts/image.ts'
import { scopeBrowserCache } from '../../packages/contracts/browser-cache.ts'
import { isInlineReceipt } from '../../packages/contracts/agent-source.ts'
import { mountAgentDisplay } from './agent-display.ts'

/** 登录页只显示企业入口，当前账号和对话模式由已验证的会话返回。 */
export function portal(): string {
  const contour = 'M56 29H110V106H183V29H237V235H183V152H110V235H56Z'
  const lines = Array.from({ length: 22 }, (_, index) =>
    `<path d="${contour}" transform="translate(${index * 2.5} ${-index * 1.6})" opacity="${0.17 + index * 0.035}"/>`).join('')
  const mark = '<svg aria-hidden="true" viewBox="0 0 28 28" fill="currentColor"><path d="M2 8 14 1l12 7-12 7zM2 12l12 7 12-7v5l-12 7-12-7z"/></svg>'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>企业工作台 · DeepSeek Harness</title>
<style>
*{box-sizing:border-box}
:root{font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#17223c;background:#f1f4f9;--blue:#244ed9;--line:#dce3ee;--muted:#596982}
body,h1,h2,h3,p{margin:0}
[hidden]{display:none!important}
button,input{font:inherit;color:inherit}
button,a,input::file-selector-button{cursor:pointer}
button,input{border-radius:9px;border:1px solid var(--line);padding:9px 13px;background:white}
button:hover:enabled{background:#f0f4fb}
button:disabled{cursor:default;opacity:.5}
button.primary{border-color:transparent;background:var(--blue);color:white;font-weight:600}
button.primary:hover:enabled{background:#183fbe}
:focus-visible{outline:3px solid #718ff9;outline-offset:3px}
input{width:100%;min-width:0;height:44px}
input:focus{border-color:var(--blue)}
input::placeholder{color:#8491a6}
label{display:block;font-weight:550;margin:17px 0 6px}
a{color:var(--blue);text-decoration:none}
a:hover{text-decoration:underline}
.muted,small{color:var(--muted)}
svg{display:block;width:20px;height:20px;flex:none}
.brand,header,.row,footer,li{display:flex;align-items:center;gap:10px}
.brand{font-size:16px;font-weight:650;letter-spacing:.02em;white-space:nowrap}
.brand svg{width:26px;height:26px}
.spread{justify-content:space-between}
.center{min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px}
.panel{width:min(100%,850px);background:white;border-radius:22px;display:grid;grid-template-columns:43% 57%;overflow:hidden;box-shadow:0 22px 65px #213c7414,0 2px 8px #20345a08}
.cover{display:flex;flex-direction:column;justify-content:space-between;color:white;background:linear-gradient(145deg,#13286e,#244cce 62%,#4074f3);padding:34px}
.cover h2{font-size:24px;font-weight:550}
.cover .art{width:100%;height:auto;margin:12px 0}
.cover p{opacity:.86;margin-top:4px;font-size:13px}
#signIn{display:flex;flex-direction:column;justify-content:center;padding:56px clamp(32px,6vw,70px) 32px}
h1{font-size:28px;letter-spacing:-.02em;font-weight:650;margin-bottom:4px}
#signIn>p.muted{margin-bottom:13px}
#login{margin-top:26px;height:45px;font-size:15px}
.notice{min-height:22px;margin-top:10px;color:#b02834;overflow-wrap:anywhere;font-size:13px}
#desk{height:100vh;height:100dvh;display:flex;flex-direction:column;background:white}
header{flex:none;padding:0 16px;height:48px;border-bottom:1px solid var(--line)}
header .brand{font-size:14px;gap:7px}
header .brand svg{color:var(--blue);width:22px;height:22px}
header button,.quiet{flex:none;border:0;background:transparent;padding:6px 9px;font-size:13px}
#chat-mode{white-space:nowrap;color:#205c53;font-size:12px}
#identity{margin-left:auto;max-width:40vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#files,#memories{display:flex;align-items:center;gap:5px;border:1px solid var(--line)}
#files svg,#memories svg{width:16px;height:16px}
#frameBox{position:relative;flex:1;min-height:0}
iframe{display:block;border:none;width:100%;height:100%}
#opening{position:absolute;inset:0;background:white;display:grid;place-items:center}
dialog{width:min(100%,440px);max-width:100%;max-height:none;height:100%;padding:0;border:0;margin:0 0 0 auto;color:inherit;box-shadow:-10px 0 48px #122d5521}
dialog[open]{display:flex;flex-direction:column}
dialog::backdrop{background:#10234242}
dialog>section,dialog>footer,dialog>form{padding:18px 24px}
dialog h2{font-size:20px}
dialog h3{font-size:15px;font-weight:600}
dialog .quiet{font-size:20px;line-height:1.2}
#addFile{border-block:1px solid var(--line);background:#f8faff}
#addFile label:first-child{margin-top:0}
#assetFile{padding:6px;line-height:30px;font-size:13px}
input::file-selector-button{border:none;color:#2446b8;background:#eef3ff;padding:7px 10px;margin-right:9px;border-radius:5px}
#addFile .row{margin-top:16px}
#upload{padding:7px 17px}
#fileNote{margin-top:6px}
#fileNote:empty{min-height:0;margin:0}
#fileNote.ok{color:#116b52}
#library{flex:1;min-height:100px;overflow:auto}
ul{margin:8px 0 0;padding:0;list-style:none}
li{gap:13px;padding:13px 0;border-bottom:1px solid #edf0f5}
li img{width:54px;height:54px;object-fit:contain;border-radius:7px;background:#f1f4fa}
li strong{display:block;font:600 14px/1.65 ui-monospace,monospace}
li button{margin-left:auto;font-size:13px;padding:6px 12px}
#empty{text-align:center;padding:34px 0}
footer{border-top:1px solid var(--line);font-size:13px}
@media(max-width:680px){
  .center{padding:16px}
  .panel{display:block;max-width:410px;border-radius:17px}
  .cover{position:relative;padding:20px 24px;overflow:hidden}
  .cover h2{margin-top:20px;font-size:19px}
  .cover .art{position:absolute;width:138px;right:8px;top:0;opacity:.85}
  .cover p{display:none}
  #signIn{padding:28px 24px 14px}
  h1{font-size:23px}
  input{font-size:16px}
  header{gap:5px;padding:0 8px;height:auto;min-height:48px;flex-wrap:wrap}
  #chat-mode{order:1;width:100%;padding:0 4px 4px}
  #identity{min-width:0;font-size:12px}
  header button{padding:6px}
  dialog>section,dialog>footer,dialog>form{padding:14px 18px}
}
@media(max-height:560px){dialog[open]{display:block;overflow:auto}#library{overflow:visible}}
${workPanelStyle}
${projectStyle}
${workfileStyle}
${memoryStyle}
${imageStyle}
${imageMetricsStyle}
</style>
</head>
<body>
<div id="checking" class="center muted" role="status">正在核对登录状态…</div>
<main id="gate" class="center" hidden>
  <div class="panel">
    <section class="cover">
      <div class="brand">${mark} DSH 企业版</div>
      <svg class="art" aria-hidden="true" viewBox="0 -22 340 276" fill="none" stroke="#e2eeff" stroke-width="1.15" stroke-linejoin="round">${lines}</svg>
      <div><h2>DeepSeek Harness</h2><p>企业工作台</p></div>
    </section>
    <form id="signIn" method="post">
      <h1>登录工作台</h1><p class="muted">使用你的企业账号和密码登录。</p>
      <label for="username">账号</label>
      <input id="username" name="username" autocomplete="username" required spellcheck="false" autocapitalize="none" placeholder="输入账号">
      <label for="password">密码</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required placeholder="输入密码">
      <button id="login" class="primary" type="submit">登录</button>
      <p id="loginNote" class="notice" role="alert"></p>
    </form>
  </div>
</main>
<main id="desk" hidden>
  <header>
    <div class="brand">${mark}个人工作区</div>
    <span id="chat-mode"></span>
    <span id="identity" class="muted"></span>
    ${workButton}
    ${projectButton}
    ${workfileButton}
    <button id="images" aria-haspopup="dialog" aria-controls="imagePanel">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 3H20Q21 3 21 4V20Q21 21 20 21H4Q3 21 3 20V4Q3 3 4 3ZM3 17L9 11L14 16L17 13L21 17"/><circle cx="16" cy="8" r="1.5"/></svg>
      生图
    </button>
    <button id="memories" aria-haspopup="dialog" aria-controls="memoryPanel">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M7 3H20V21H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM4 18a3 3 0 0 1 3-3h13M10 3v8l3-2 3 2V3"/></svg>
      记忆
    </button>
    <button id="files" aria-haspopup="dialog" aria-controls="drawer">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M2 6a2 2 0 0 1 2-2h6l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M2 10h20"/></svg>
      文件
    </button>
    <button id="logout" type="button">退出</button>
  </header>
  <div id="frameBox"><p id="opening" class="muted" role="status">正在打开工作区…</p></div>
</main>
<dialog id="drawer" aria-labelledby="drawerTitle">
  <section class="row spread"><h2 id="drawerTitle">我的文件</h2><button id="close" class="quiet" aria-label="关闭文件抽屉">×</button></section>
  <form id="addFile" method="post">
    <label for="assetId">素材编号</label>
    <input id="assetId" inputmode="numeric" maxlength="12" required pattern="[1-9][0-9]{0,11}" placeholder="1–12 位正整数" title="请输入 1–12 位正整数">
    <label for="assetFile">图片文件</label>
    <input id="assetFile" type="file" accept="image/png,.png" required>
    <div class="row spread"><small>仅支持 PNG，最大 2 MiB</small><button id="upload" type="submit" class="primary">上传</button></div>
    <p role="status" id="fileNote" class="notice"></p>
  </form>
  <section id="library">
    <div class="row spread"><h3>私有素材</h3><span id="total" class="muted"></span></div>
    <p id="empty" role="status" class="muted"></p>
    <ul id="list"></ul>
  </section>
  <footer class="spread">
    <button id="previous">上一页</button><span id="page" class="muted"></span><button id="next">下一页</button>
  </footer>
</dialog>
${memoryMarkup}
${imageMarkup}
${workfileMarkup}
${workMarkup}
<script>(${mountPortal.toString()})(${mountMemoryPanel.toString()},${JSON.stringify(memoryCodes)},${mountImagePanel.toString()},${JSON.stringify(imageCodes)},${scopeBrowserCache.toString()},${isImageVersions.toString()},${mountImageComposer.toString()},${JSON.stringify(Object.keys(aspectCodes))},${maxReferences},${mountImageMetrics.toString()},${JSON.stringify(ImageQuality)},${mountAgentDisplay.toString()},${isInlineReceipt.toString()},${workfileMount},${mountWorkPanel.toString()},${JSON.stringify(workLabels)},${projectMount})</script>
</body>
</html>`
}

/** 浏览器端独立运行。所有数据写入文本节点，脚本不嵌入账号或会话值。 */
function mountPortal(mountMemory: typeof mountMemoryPanel, codes: typeof memoryCodes,
  mountImages: typeof mountImagePanel, imageEnums: typeof imageCodes, scopeCache: typeof scopeBrowserCache,
  checkVersions: typeof isImageVersions, mountComposer: typeof mountImageComposer, ratios: string[], limit: number,
  mountMetrics: typeof mountImageMetrics, quality: typeof ImageQuality,
  mountReceipts: typeof mountAgentDisplay, validateReceipt: typeof isInlineReceipt, mountWorkfiles: () => {reset():void;summary():string|undefined},
  mountWork:typeof mountWorkPanel, panelLabels:typeof workLabels, projects:ProjectPanel): void {
  // 上游若因过期重定向到入口，只通知父页面，禁止在内嵌入口中再次创建工作区。
  if (window.parent !== window) {
    window.parent.postMessage('portal:expired', location.origin)
    return
  }
  function get<T extends HTMLElement>(id: string, type: new () => T): T {
    const node = document.getElementById(id)
    if (!(node instanceof type)) throw new Error('页面未能加载，请刷新。')
    return node
  }
  const byId = (id: string) => get(id, HTMLElement)
  const signIn = get('signIn', HTMLFormElement)
  const username = get('username', HTMLInputElement)
  const password = get('password', HTMLInputElement)
  const login = get('login', HTMLButtonElement)
  const loginNote = byId('loginNote')
  const desk = byId('desk')
  const frameBox = byId('frameBox')
  const drawer = get('drawer', HTMLDialogElement)
  const fileForm = get('addFile', HTMLFormElement)
  const assetId = get('assetId', HTMLInputElement)
  const assetFile = get('assetFile', HTMLInputElement)
  const upload = get('upload', HTMLButtonElement)
  const note = byId('fileNote')
  const list = byId('list')
  const empty = byId('empty')
  const previous = get('previous', HTMLButtonElement)
  const next = get('next', HTMLButtonElement)
  const channel = new BroadcastChannel('dsh-portal')
  let session = new AbortController()
  let csrf = ''
  let identity: string | null = null
  scopeCache(() => identity)
  let page = 1
  let listVersion = 0
  let checking = false
  const links = new Set<string>()

  function clearFiles(): void {
    listVersion++
    links.forEach(link => URL.revokeObjectURL(link))
    links.clear()
    list.replaceChildren()
    for (const id of ['total', 'page', 'empty']) byId(id).textContent = ''
    previous.disabled = next.disabled = true
  }

  function reset(): void {
    session.abort()
    session = new AbortController()
    csrf = ''
    identity = null
    checking = false
    frameBox.querySelector('iframe')?.remove()
    desk.hidden = true
    byId('identity').textContent = ''
    byId('chat-mode').textContent = ''
    byId('gate').hidden = true
    byId('checking').hidden = false
    drawer.close()
    workCenter.reset()
    workfiles.reset()
    memories.reset()
    images.reset()
    clearFiles()
    signIn.reset()
    fileForm.reset()
    note.textContent = loginNote.textContent = ''
    login.disabled = upload.disabled = false
  }

  function showLogin(message: string): void {
    byId('checking').hidden = true
    byId('gate').hidden = false
    loginNote.textContent = message
    if (username.value) password.focus()
    else username.focus()
  }

  function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }
  const invalid = '服务响应异常，请刷新后重试。'
  const expired = '登录已失效，请重新登录。'
  const validId = /^[1-9][0-9]{0,11}$/
  const message = (error: unknown) => error instanceof Error ? error.message : invalid

  // 请求和当前会话一起失效。所有写操作只发送一次。
  async function request(path: string, init: RequestInit = {}, binary = false): Promise<unknown> {
    const signal = AbortSignal.any([session.signal, AbortSignal.timeout(15_000), ...(init.signal ? [init.signal] : [])])
    const headers = new Headers(init.headers)
    if (csrf && path !== 'session') headers.set('X-CSRF-Token', csrf)
    const response = await fetch('/api/v1/' + path, { ...init, headers, signal,
      credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store' })
      .catch(() => { throw new Error('连接中断，请刷新核对处理结果。') })
    signal.throwIfAborted()
    if (response.status === 401 && identity !== null) {
      reset()
      void sync(expired)
      throw new Error(expired)
    }
    const type = response.headers.get('content-type')?.split(';')[0]
    if (binary && response.ok && (type?.startsWith('image/') ||
      (path.endsWith('/download') && type === 'application/octet-stream'))) {
      const file = await response.blob()
      signal.throwIfAborted()
      return file
    }
    const envelope: unknown = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (!record(envelope) || typeof envelope.message !== 'string' || !envelope.message.trim()
      || !('data' in envelope) || typeof envelope.code !== 'number' || Object.keys(envelope).length !== 3)
      throw Object.assign(new Error(invalid), { status: response.status })
    if (!response.ok || envelope.code !== 200 || binary) {
      throw Object.assign(new Error(envelope.message), { code: envelope.code, status: response.status })
    }
    return envelope.data
  }

  // 仅在用户点击复制时写入剪贴板。内网 HTTP 下使用当前弹窗内的临时选区。
  async function copyText(text: string) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
    const previous = document.activeElement
    const input = document.createElement('textarea')
    input.readOnly = true
    input.value = text
    input.style.cssText = 'position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0'
    const parent = previous?.closest('dialog') ?? document.body
    parent.append(input)
    try {
      input.select()
      if (!document.execCommand('copy')) throw Error('请手动复制')
    } finally {
      input.remove()
      if (previous instanceof HTMLElement) previous.focus({preventScroll:true})
    }
  }

  const workfiles = mountWorkfiles()
  const workCenter = mountWork(request,panelLabels,copyText,projects,workfiles.summary)
  const memories = mountMemory({ get, request, record, message }, codes)
  const composer = mountComposer({ request, record, message }, ratios, limit, imageEnums.referenceBytes)
  const metrics = mountMetrics({ get, request, record }, quality, ratios, imageEnums.engine)
  const images = mountImages({ get, request, record, message, copyText, checkVersions, edit: composer.edit, metrics }, imageEnums)

  /** 同一份对话可从不同设备查看。只转换已知的生图回执，任务仍由服务端按当前登录账号查找。 */
  function bindImageLinks(doc: Document) {
    const local = imageEnums.receiptPrefix
    const current = location.origin + '/portal#image-'
    const retired = 'http://localhost:18682/portal#image-'
    const taskId = new RegExp(imageEnums.uuid)
    const registered = /^(?:(?:真实|模拟)(?:参考图生图|文生图)|本地换背景)任务已登记。$/u
    const legacyLabel = '查看进度和成品'
    const selector = [local, current, retired].map(prefix => 'a[href^="' + prefix + '"]').join(',')
    const style = doc.createElement('style')
    style.textContent = `
      [data-image-batch]{display:grid;align-items:start;gap:16px;max-width:760px;margin:10px 0 14px;
        grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}
      [data-image-batch="2"],[data-image-batch="4"]{max-width:720px}
      [data-image-batch]>:is(blockquote,button){grid-column:1/-1}
      [data-image-batch]>[data-image-task]{margin:0!important}
      [data-image-batch]>[hidden]{display:none!important}
    `
    doc.head.append(style)
    type View = ReturnType<typeof images.showInline> & { id: string; marker: HTMLElement; controller: AbortController }
    const cards = new Map<HTMLAnchorElement, View>()
    const owners = new WeakMap<HTMLAnchorElement, { id: string; session: string }>()
    const changed = new Set<Element>()
    // 只有连续的独立回执段落才能合并排版。按原文顺序定位，保留 React 管理的节点和普通正文。
    function arrange() {
      for (const host of changed) {
        if (!host.isConnected) continue
        const views: View[] = []
        for (const link of host.querySelectorAll<HTMLAnchorElement>(':scope > p > a')) {
          const item = cards.get(link)
          if (item?.marker === link.parentElement) views.push(item)
        }
        // 流式工具记录会在回执前插入引用段和折叠按钮，二者独占一行。
        const children = Array.from(host.children)
        const start = children.length - views.length * 2
        const batch = views.length >= 2 && views.length <= 5 && start >= 0
          && children.slice(0, start).every(child => child.matches('blockquote,button'))
          && views.every((item, i) => children[start + i * 2] === item.card && children[start + i * 2 + 1] === item.marker)
        if (batch) host.setAttribute('data-image-batch', String(views.length))
        else host.removeAttribute('data-image-batch')
        views.forEach((item, i) => item.position(batch ? i + 1 : 0))
      }
      changed.clear()
    }
    function detach(link: HTMLAnchorElement) {
      const item = cards.get(link)
      if (!item) return
      if (item.card.parentElement) changed.add(item.card.parentElement)
      item.controller.abort()
      item.marker.hidden = false
      cards.delete(link)
    }
    function update(root: Element) {
      if (!root.isConnected) return
      const links = root.querySelectorAll(selector)
      for (const link of root.matches(selector) ? [root, ...links] : links) {
        const href = link.getAttribute('href') ?? ''
        const oldAddress = href.startsWith(retired)
        const id = href.slice(oldAddress ? retired.length : href.startsWith(local) ? local.length : current.length)
        if (!taskId.test(id)) continue
        const anchor = link as HTMLAnchorElement
        const label = anchor.textContent?.trim() ?? ''
        const paragraph = anchor.closest('p')
        const number = paragraph?.nextElementSibling
        const matchingNumber = number?.tagName === 'P' && number.textContent?.trim() === '任务编号 ' + id
        // 早期回执凭同一条助手消息中的独立编号找回原单，不访问其已停用的地址。
        if (oldAddress && !(label === legacyLabel && matchingNumber
          && anchor.closest('[data-chat-flow-kind="assistant-step"]'))) continue
        if (href !== current + id) anchor.setAttribute('href', current + id)
        if (!anchor.closest('[data-chat-flow-kind="assistant-step"]') || !(registered.test(label) || label === legacyLabel)) {
          detach(anchor)
          continue
        }
        const text = paragraph?.textContent?.trim() ?? ''
        // 标准回执整段由卡片接替。混排时只隐藏回执链接，保留周围正文。
        const wholeReceipt = text === label || (label === legacyLabel && text.endsWith(label)
          && registered.test(text.slice(0, -label.length)))
        const marker = paragraph && wholeReceipt && paragraph.children.length === 1 && paragraph.firstElementChild === anchor
          ? paragraph : anchor
        if (matchingNumber) number.setAttribute('hidden','')
        // 切换时旧消息可能仍在 DOM 中。先停查并撤销私有 URL，只在原会话恢复同一回执。
        const key = anchor.closest('[data-conversation-session]')?.getAttribute('data-conversation-session')
        const owner = owners.get(anchor)
        if ((owner?.id === id && owner.session !== key) || anchor.closest('[data-chat-flow-kind]')?.closest('[hidden]')) {
          detach(anchor)
          if (!marker.hidden) marker.hidden = true
          continue
        }
        if (key && owner?.id !== id) owners.set(anchor, { id, session: key })
        const existing = cards.get(anchor)
        if (existing?.id === id && existing.marker === marker && existing.card.isConnected) {
          if (marker.previousElementSibling !== existing.card) {
            marker.before(existing.card)
            if (marker.parentElement) changed.add(marker.parentElement)
          }
          continue
        }
        detach(anchor)
        const controller = new AbortController()
        const view = images.showInline(marker, id, controller.signal)
        marker.hidden = true
        cards.set(anchor, { id, marker, ...view, controller })
        if (marker === paragraph && marker.parentElement) changed.add(marker.parentElement)
      }
    }
    function updateReceipt(element: Element) {
      update(element)
      if (element.tagName === 'P' && element.textContent?.trim().startsWith('任务编号 ') && element.previousElementSibling)
        update(element.previousElementSibling)
    }
    update(doc.documentElement)
    arrange()
    const observer = new MutationObserver(records => {
      for (const [link, item] of cards) {
        if (!link.isConnected || link.getAttribute('href') !== current + item.id) detach(link)
        else if (!item.card.isConnected) update(link)
      }
      for (const change of records) {
        const target = change.target.nodeType === 1 ? change.target as Element : change.target.parentElement
        if (change.type === 'attributes') {
          if (target && (change.attributeName !== 'hidden' || target.querySelector('[data-chat-flow-kind="assistant-step"]')
            || target.matches('[data-chat-flow-kind="assistant-step"]'))) update(target)
          continue
        }
        if (target?.hasAttribute('data-image-batch')) changed.add(target)
        const paragraph = target?.closest('p')
        if (paragraph && !target?.closest('[data-image-task]')) updateReceipt(paragraph)
        for (const item of change.addedNodes) if (item.nodeType === 1) updateReceipt(item as Element)
      }
      arrange()
    })
    observer.observe(doc, { childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: ['href', 'hidden', 'data-conversation-session'] })
    function dispose() {
      observer.disconnect()
      for (const link of cards.keys()) detach(link)
      changed.clear()
      style.remove()
    }
    session.signal.addEventListener('abort', dispose, {once:true})
    doc.defaultView?.addEventListener('pagehide', dispose, {once:true})
    // 官方聊天视图点击时会使用渲染前的链接。拦截本工作区回执并在当前页展示相应任务。
    doc.addEventListener('click', event => {
      const href = (event.target as Element | null)?.closest?.('a[href]')?.getAttribute('href')
      if (!href?.startsWith(current) || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const id = href.slice(current.length)
      if (!taskId.test(id)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      images.openTask(id)
    }, {capture:true, signal:session.signal})
  }

  function openWorkspace(name: string, liveChat: boolean): void {
    identity = name
    memories.start()
    images.start()
    byId('identity').textContent = name
    byId('chat-mode').textContent = liveChat ? 'DeepSeek · deepseek-flash' : '本地模拟对话'
    byId('checking').hidden = byId('gate').hidden = true
    desk.hidden = false
    byId('opening').hidden = false
    byId('opening').textContent = '正在打开工作区…'
    const frame = document.createElement('iframe')
    frame.id = 'workspace'
    frame.title = '对话工作区'
    frame.src = '/'
    frame.addEventListener('load', () => {
      if (!frame.isConnected) return
      if (frame.contentDocument?.contentType === 'application/json') {
        byId('opening').textContent = '工作区暂时不可用，请刷新后重试。'
        byId('opening').hidden = false
        void sync()
      } else {
        byId('opening').hidden = true
        if (frame.contentDocument?.documentElement) {
          bindImageLinks(frame.contentDocument)
          if (liveChat) mountReceipts(frame.contentDocument, session.signal, request, validateReceipt)
          if (liveChat) composer.bind(frame.contentDocument, session.signal)
        }
      }
    })
    frameBox.append(frame)
  }

  async function sync(reason = ''): Promise<void> {
    if (checking) return
    checking = true
    const current = session
    try {
      const data = await request('session')
      if (current.signal.aborted) return
      if (!record(data) || typeof data.csrf !== 'string' || !data.csrf ||
        !(data.username === null || (typeof data.username === 'string' && data.username))) throw new Error(invalid)
      if (identity !== null && (identity !== data.username || csrf !== data.csrf)) {
        reset()
        reason = expired
      }
      csrf = data.csrf
      if (data.username === null) showLogin(reason)
      else if (data.canManageAgent === true && data.username === 'admin') {
        // 管理员独立渲染，不加载员工工作区、缓存或文件。
        location.replace('/portal')
      }
      else if (typeof data.liveChat !== 'boolean') throw new Error(invalid)
      else if (identity === null) openWorkspace(data.username, data.liveChat)
    } catch (error) {
      if (!current.signal.aborted) {
        reset()
        showLogin(message(error))
      }
    } finally {
      if (current === session) checking = false
    }
  }

  signIn.onsubmit = async event => {
    event.preventDefault()
    if (login.disabled) return
    const current = session
    login.disabled = true
    loginNote.textContent = ''
    try {
      if (!csrf) await sync()
      if (!csrf || identity !== null || current.signal.aborted) return
      await request('login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.value.trim(), password: password.value }) })
      if (current.signal.aborted) return
      channel.postMessage('login')
      reset()
      await sync()
    } catch (error) {
      if (!current.signal.aborted) loginNote.textContent = message(error)
    } finally {
      if (current === session) {
        password.value = ''
        login.disabled = false
      }
    }
  }

  byId('logout').onclick = async () => {
    const token = csrf
    reset()
    csrf = token
    const current = session
    try {
      await request('logout', { method: 'POST' })
      if (current.signal.aborted) return
      channel.postMessage('logout')
      await sync()
    } catch {
      if (!current.signal.aborted) {
        csrf = ''
        showLogin('未能确认退出。请刷新并核对登录状态。')
      }
    }
  }
  window.addEventListener('message', event => {
    if (event.origin === location.origin && event.source === frameBox.querySelector('iframe')?.contentWindow
      && event.data === 'portal:expired') {
      reset()
      showLogin(expired)
    }
  })
  channel.onmessage = event => {
    if (event.data === 'logout' || event.data === 'login') {
      reset()
      void sync(event.data === 'logout' ? expired : '')
    }
  }
  window.addEventListener('pagehide', reset)
  window.addEventListener('pageshow', event => { if (event.persisted) void sync() })
  document.addEventListener('visibilitychange', () => { if (!document.hidden && identity) void sync() })
  window.setInterval(() => { if (identity) void sync() }, 15_000)

  function notify(text: string, ok = false): void {
    note.classList.toggle('ok', ok)
    note.textContent = text
  }
  async function readFile(path: string, version: number): Promise<string | undefined> {
    const file = await request(path, {}, true)
    if (version !== listVersion) return
    if (!(file instanceof Blob)) throw new Error(invalid)
    const link = URL.createObjectURL(file)
    links.add(link)
    return link
  }

  function item(asset: unknown, version: number): HTMLLIElement {
    if (!record(asset) || typeof asset.assetId !== 'string' || !validId.test(asset.assetId)
      || typeof asset.publicId !== 'string' || !asset.publicId || /^\.{1,2}$/.test(asset.publicId)
      || typeof asset.width !== 'number' || typeof asset.height !== 'number' || typeof asset.byteSize !== 'number') {
      throw new Error(invalid)
    }
    const path = 'files/' + encodeURIComponent(asset.publicId)
    const row = document.createElement('li')
    row.dataset.assetId = asset.assetId
    const img = document.createElement('img')
    img.alt = '缩略图'
    const detail = document.createElement('div')
    const title = document.createElement('strong')
    title.textContent = '#' + asset.assetId
    const size = document.createElement('small')
    size.textContent = asset.width + ' × ' + asset.height + ' · ' + Math.ceil(asset.byteSize / 1024) + ' KiB'
    detail.append(title, size)
    const download = document.createElement('button')
    download.textContent = '下载'
    download.onclick = async () => {
      download.disabled = true
      try {
        const link = await readFile(path + '/download', version)
        if (!link) return
        const anchor = document.createElement('a')
        anchor.href = link
        anchor.download = 'asset-' + asset.assetId + '.png'
        anchor.click()
        setTimeout(() => { URL.revokeObjectURL(link); links.delete(link) }, 1000)
      } catch (error) {
        if (version === listVersion) notify(message(error))
      } finally { download.disabled = false }
    }
    const select = document.createElement('button')
    const reference = '【参考图 #' + asset.assetId + '】'
    select.textContent = '复制参考编号'
    select.dataset.action = 'reference'
    select.onclick = async () => {
      try {
        await copyText(reference)
        if (version === listVersion) notify('已复制' + reference + '，请粘贴到生图要求前。仅限获准外发的素材。', true)
      } catch {
        if (version === listVersion) notify('请手动复制' + reference + '并粘贴到生图要求前。仅限获准外发的素材。')
      }
    }
    const actions = document.createElement('div')
    actions.className = 'asset-actions'
    actions.append(select, download)
    row.append(img, detail, actions)
    void readFile(path + '/thumbnail', version).then(link => {
      if (link) img.src = link
    }).catch(() => { img.alt = '预览失败' })
    return row
  }

  async function loadPage(number: number): Promise<void> {
    clearFiles()
    const version = listVersion
    empty.hidden = false
    empty.textContent = '正在加载文件…'
    try {
      const result = await request('assets?pageNum=' + number + '&pageSize=10')
      if (version !== listVersion) return
      if (!record(result) || !Array.isArray(result.list) || typeof result.total !== 'number'
        || result.pageNum !== number || typeof result.pageSize !== 'number' || result.pageSize < 1) throw new Error(invalid)
      const pages = Math.max(1, Math.ceil(result.total / result.pageSize))
      list.replaceChildren(...result.list.map(asset => item(asset, version)))
      empty.hidden = result.list.length > 0
      empty.textContent = '还没有文件。选一张 PNG 上传后即可在这里查看。'
      byId('total').textContent = '共 ' + result.total + ' 个'
      byId('page').textContent = number + ' / ' + pages
      page = number
      previous.disabled = page <= 1
      next.disabled = page >= pages
      byId('library').scrollTop = 0
    } catch (error) {
      if (version === listVersion) empty.textContent = message(error)
    }
  }
  previous.onclick = () => loadPage(page - 1)
  next.onclick = () => loadPage(page + 1)
  byId('files').onclick = () => {
    drawer.showModal()
    void loadPage(1)
  }
  byId('close').onclick = () => drawer.close()
  drawer.onclose = () => {
    clearFiles()
    fileForm.reset()
    notify('')
  }
  fileForm.onsubmit = async event => {
    event.preventDefault()
    if (upload.disabled) return
    if (!validId.test(assetId.value)) {
      notify('请输入 1–12 位正整数。')
      return
    }
    const file = assetFile.files?.[0]
    if (!file || file.type !== 'image/png' || !file.size || file.size > 2 * 1024 * 1024) {
      notify('请选择不超过 2 MiB 的 PNG 图片。')
      return
    }
    const current = session
    upload.disabled = true
    notify('正在上传…', true)
    try {
      await request('assets/' + encodeURIComponent(assetId.value), {
        method: 'POST', headers: { 'Content-Type': 'image/png' }, body: file,
      })
      if (current.signal.aborted || !drawer.open) return
      fileForm.reset()
      notify('上传成功。', true)
      await loadPage(1)
    } catch (error) {
      if (!current.signal.aborted && drawer.open) notify(message(error))
    } finally {
      if (!current.signal.aborted) upload.disabled = false
    }
  }
  void sync()
}
