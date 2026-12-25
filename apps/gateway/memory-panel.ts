import { Reason } from '../../packages/contracts/enums.ts'
import { memoryEnumRegistry } from '../../packages/contracts/memory-codes.ts'

// 静态页面只注入公开的枚举和文字，个人记录按当前登录会话读取。
export const memoryCodes = {
  kind: memoryEnumRegistry.kindCode.codes,
  status: memoryEnumRegistry.statusCode.codes,
  kindLabels: memoryEnumRegistry.kindCode.labels,
  statusLabels: memoryEnumRegistry.statusCode.labels,
  topics: memoryEnumRegistry.topicCode.labels,
  stale: Reason.StaleVersion,
}

export const memoryStyle = `
#memoryPanel{width:min(100%,510px)}
#memoryPanel .row button,#memoryAction button{font-size:13px;padding:7px 12px}
#memoryPanel .row .quiet{font-size:21px;padding:4px 8px}
#memoryPanel #memoryRefresh{margin-left:auto;border:0;color:var(--blue)}
#memoryPanel form{background:#f8faff;border-block:1px solid var(--line);padding-block:15px}
#memoryPanel label,#memoryAction label{margin:0 0 7px}
#memoryPanel textarea,#memoryAction textarea{display:block;width:100%;font:inherit;color:inherit;line-height:1.55;resize:vertical;min-height:68px;max-height:160px;border:1px solid #cfd9e7;border-radius:9px;padding:10px 12px;margin-bottom:10px}
#memoryPanel form button{flex:none}
#memoryNotice{margin:8px 0 0}
#memoryNotice:empty,#memoryActionError:empty{display:none}
#memoryNotice.ok{color:#116b52}
#memoryPanel .filters{padding-block:14px 8px}
.memory-filters{padding:3px;gap:0;background:#eff3fa;border-radius:9px}
#memoryPanel .memory-filters button{border:0;color:var(--muted);background:none;padding:5px 13px;border-radius:7px}
#memoryPanel .memory-filters button[aria-pressed=true]{background:white;box-shadow:0 1px 4px #11274718;color:var(--blue);font-weight:600}
#memoryBody{flex:1;min-height:120px;overflow:auto;padding-block:0 14px}
#memoryEmpty{padding:36px 0;text-align:center}
#memoryList{margin:0}
#memoryList li{display:block;overflow-wrap:anywhere;padding:16px 0}
#memoryList li:last-child{border:0}
#memoryList h3{margin:7px 0 3px;font-size:16px}
#memoryList .meta,#memorySummary{color:var(--muted);font-size:13px;overflow-wrap:anywhere}
#memoryList .badge{font-size:12px;white-space:nowrap;background:#f1f3f8;color:var(--muted);padding:2px 9px;border-radius:6px}
#memoryList .active{color:#096650;background:#e4f6f0}
#memoryList .pending{color:#83530c;background:#fff3d9}
#memoryPanel .actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:11px}
#memoryPanel .actions button{padding:5px 10px;margin:0}
#memoryPanel .actions .remove{margin-left:auto;color:#ae2c38;border-color:transparent}
#memoryAction{height:auto;width:min(410px,calc(100% - 32px));max-height:90dvh;border-radius:16px;margin:auto}
#memoryAction form{padding:23px;overflow:auto}
#memorySummary{margin:6px 0 16px;white-space:pre-wrap}
#memoryAction .row{justify-content:flex-end;margin-top:18px}
#memoryAction #memoryDeleteConfirm{background:#b82e3d}
@media(max-width:410px){#files svg,#memories svg{display:none}#memoryPanel .memory-filters button{padding-inline:10px}}
@media(max-width:680px){#memoryPanel textarea,#memoryAction textarea{font-size:16px}}
@media(max-height:620px){#memoryPanel[open]{display:block;overflow:auto}#memoryBody{overflow:visible}}
`

export const memoryMarkup = `
<dialog id="memoryPanel" aria-labelledby="memoryHeading">
  <section class="row">
    <h2 id="memoryHeading">我的记忆</h2>
    <button id="memoryRefresh">刷新</button>
    <button class="quiet" id="memoryClose" aria-label="关闭记忆面板">×</button>
  </section>
  <form id="memoryForm" method="post">
    <label for="memoryText">告诉我你的偏好</label>
    <textarea id="memoryText" rows="2" required placeholder="例如，以后水杯主图用浅灰背景，清单先给汇总" aria-describedby="memoryHint"></textarea>
    <div class="row spread">
      <small id="memoryHint">用自己的话写，可一次添加多项。请勿填写敏感信息。</small>
      <button id="memorySave" type="submit" class="primary">保存记忆</button>
    </div>
    <p id="memoryNotice" class="notice" role="status"></p>
  </form>
  <section class="row spread filters">
    <div role="group" aria-label="筛选记忆类型" class="memory-filters row">
      <button id="memoryAll" aria-pressed="true">全部</button>
      <button id="memoryPersonal" aria-pressed="false">个人</button>
      <button id="memoryImage" aria-pressed="false">生图</button>
    </div>
    <small id="memoryTotal"></small>
  </section>
  <section id="memoryBody">
    <p id="memoryEmpty" class="muted" role="status"></p>
    <ul id="memoryList" aria-label="我的规则"></ul>
  </section>
  <footer class="spread">
    <button id="memoryPrevious">上一页</button>
    <span id="memoryPage" class="muted"></span>
    <button id="memoryNext">下一页</button>
  </footer>
</dialog>
<dialog id="memoryAction" aria-labelledby="memoryActionTitle">
  <form id="memoryActionForm" method="post">
    <h2 id="memoryActionTitle"></h2>
    <p id="memorySummary"></p>
    <div id="memoryEdit">
      <label for="memoryRule">修改这项规则</label>
      <textarea id="memoryRule" rows="2" aria-describedby="memoryEditHint"></textarea>
      <small id="memoryEditHint">限 120 字。请保留原主题和适用范围。</small>
    </div>
    <p id="memoryWarning">这条记忆的所有版本和相关摘录都会永久删除，无法恢复。原始对话和已归档图片会保留。</p>
    <p id="memoryActionError" class="notice" role="alert"></p>
    <div class="row">
      <button id="memoryCancel" type="button">取消</button>
      <button id="memoryUpdate" class="primary" type="submit">保存修改</button>
      <button id="memoryDeleteConfirm" class="primary" type="submit">永久删除</button>
    </div>
  </form>
</dialog>`

interface Portal {
  get<T extends HTMLElement>(id: string, type: new () => T): T
  request(path: string, init?: RequestInit): Promise<unknown>
  message(error: unknown): string
  record(data: unknown): data is Record<string, unknown>
}

/** 浏览器端入口，依赖由 portal 显式注入。关闭和切换身份时忽略所有迟到的响应。 */
export function mountMemoryPanel({ get, request, message, record }: Portal, codes: typeof memoryCodes) {
  // 内网 HTTP 页面可以使用 getRandomValues。两个编号仍为独立的 UUID v4。
  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID()
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
    return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-')
  }
  const node = (id: string) => get(id, HTMLElement)
  const button = (id: string) => get(id, HTMLButtonElement)
  const panel = get('memoryPanel', HTMLDialogElement)
  const modal = get('memoryAction', HTMLDialogElement)
  const form = get('memoryForm', HTMLFormElement)
  const actionForm = get('memoryActionForm', HTMLFormElement)
  const text = get('memoryText', HTMLTextAreaElement)
  const rule = get('memoryRule', HTMLTextAreaElement)
  const list = node('memoryList')
  const empty = node('memoryEmpty')
  const notice = node('memoryNotice')
  const previous = button('memoryPrevious')
  const next = button('memoryNext')
  const filters = new Map<HTMLButtonElement, number | undefined>([
    [button('memoryAll'), undefined], [button('memoryPersonal'), codes.kind.Personal],
    [button('memoryImage'), codes.kind.Image],
  ])
  const kindLabels: Record<number, string> = codes.kindLabels
  const statusLabels: Record<number, string> = codes.statusLabels
  const invalid = '无法核对记忆数据，请刷新后再试。'
  let sessionId = ''
  let generation = 0
  let page = 1
  let pages = 1
  let filter: number | undefined
  let target: ReturnType<typeof read> | undefined
  let removing = false
  let busy = false

  function read(value: unknown) {
    if (!record(value)) throw new Error(invalid)
    const { memoryId, ruleText, topic, category, platform, shop, purpose, product,
      versionNo, statusCode, kindCode, topicCode, useCount } = value
    if (typeof memoryId !== 'string' || !/^[1-9][0-9]*$/.test(memoryId)
      || typeof topic !== 'string' || typeof ruleText !== 'string' || !ruleText
      || typeof versionNo !== 'number' || !Number.isSafeInteger(versionNo) || versionNo < 1
      || typeof useCount !== 'number' || !Number.isSafeInteger(useCount) || useCount < 0
      || typeof statusCode !== 'number' || !Number.isInteger(statusCode)
      || typeof kindCode !== 'number' || !Number.isInteger(kindCode)
      || typeof topicCode !== 'number' || !Number.isInteger(topicCode)) throw new Error(invalid)
    const scope = [category, platform, shop, purpose, product]
    if (!scope.every(field => typeof field === 'string')) throw new Error(invalid)
    return { memoryId, versionNo, statusCode, kindCode, topicCode, topic, ruleText, useCount,
      scope: scope.filter(Boolean).join(' · ') || '全部场景' }
  }

  function say(value: string, ok = false) {
    notice.textContent = value
    notice.classList.toggle('ok', ok)
  }

  function clearAction() {
    modal.close()
    target = undefined
    rule.value = ''
    node('memorySummary').textContent = node('memoryActionError').textContent = ''
  }

  function lock(value: boolean) {
    busy = value
    panel.setAttribute('aria-busy', String(value))
    for (const control of [...panel.querySelectorAll('button'), ...modal.querySelectorAll('button')]) {
      if (control.id !== 'memoryClose') control.disabled = value
    }
    previous.disabled = value || page <= 1
    next.disabled = value || page >= pages
    text.readOnly = rule.readOnly = value
  }

  function clear() {
    generation++
    clearAction()
    text.value = ''
    list.replaceChildren()
    page = pages = 1
    filter = undefined
    node('memoryPage').textContent = node('memoryTotal').textContent = empty.textContent = ''
    say('')
    lock(false)
  }

  type Current = () => boolean
  async function run(work: (current: Current) => Promise<void>) {
    if (busy || !sessionId || !panel.open) return
    const stamp = generation
    const current = () => stamp === generation && panel.open
    lock(true)
    say('')
    node('memoryActionError').textContent = ''
    try {
      await work(current)
    } catch (error) {
      if (!current()) return
      const info = record(error) && error.code === codes.stale
        ? '这条记忆已更新。请刷新列表，核对最新版本后再操作。' : message(error)
      if (modal.open) node('memoryActionError').textContent = info
      else say(info)
    } finally {
      if (current()) lock(false)
    }
  }

  type Rule = ReturnType<typeof read>
  function editor(item: Rule, remove: boolean) {
    target = item
    removing = remove
    node('memoryActionTitle').textContent = remove ? '永久删除这条记忆？' : '修改记忆'
    node('memorySummary').textContent = item.topic + ' · ' + item.scope + ' · 第 ' + item.versionNo + ' 版' +
      (remove ? '\n' + item.ruleText : '')
    node('memoryEdit').hidden = button('memoryUpdate').hidden = remove
    node('memoryWarning').hidden = button('memoryDeleteConfirm').hidden = !remove
    rule.value = remove ? '' : item.ruleText
    modal.showModal()
    if (remove) button('memoryCancel').focus()
    else rule.focus()
  }

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, value = '', style = '') {
    const el = document.createElement(tag)
    el.textContent = value
    el.className = style
    return el
  }

  function row(item: Rule) {
    const { statusCode, kindCode, versionNo } = item
    const li = element('li')
    li.dataset.memoryId = item.memoryId
    li.dataset.version = String(versionNo)
    const active = statusCode === codes.status.Active
    const pending = statusCode === codes.status.Pending
    const status = active ? 'active' : pending ? 'pending' : ''
    const top = element('div', '', 'row spread')
    top.append(element('span', (kindLabels[kindCode] ?? '未知类型') + ' · ' + item.topic, 'meta'),
      element('span', statusLabels[statusCode] ?? '未知状态', 'badge ' + status))
    const meta = item.scope + ' · 第 ' + versionNo + ' 版 · 使用 ' + item.useCount + ' 次'
    li.append(top, element('h3', item.ruleText), element('p', meta, 'meta'))
    if (!kindLabels[kindCode] || !codes.topics[item.topicCode] ||
      !(active || pending || statusCode === codes.status.Disabled)) return li
    const actions = element('div', '', 'actions')
    function action(title: string, fn: () => void, style = '') {
      const control = element('button', title, style)
      control.onclick = fn
      actions.append(control)
    }
    if (!active) action(pending ? '确认生效' : '重新启用', () => change(item, { statusCode: codes.status.Active }), 'primary')
    action('修改', () => editor(item, false))
    if (active) action('停用', () => change(item, { statusCode: codes.status.Disabled }))
    action('删除', () => run(async current => {
      // 一个编号可能同时列出待观察版与生效版。删除前必须看见最新版本并再次确认。
      const latest = read(await request('memories/' + item.memoryId))
      if (latest.memoryId !== item.memoryId || !statusLabels[latest.statusCode]
        || latest.statusCode === codes.status.Replaced || !kindLabels[latest.kindCode] || !codes.topics[latest.topicCode]) {
        throw new Error(invalid)
      }
      if (current()) editor(latest, true)
    }), 'remove')
    li.append(actions)
    return li
  }

  async function load(number: number, current: Current) {
    list.replaceChildren()
    node('memoryTotal').textContent = node('memoryPage').textContent = ''
    for (const [control, kind] of filters) control.setAttribute('aria-pressed', String(filter === kind))
    empty.hidden = false
    empty.textContent = '正在读取记忆…'
    const size = 20
    const path = 'memories?pageNum=' + number + '&pageSize=' + size + (filter ? '&kindCode=' + filter : '')
    try {
      const result = await request(path)
      if (!current()) return
      if (!record(result) || !Array.isArray(result.list) || result.pageNum !== number || result.pageSize !== size
        || typeof result.total !== 'number' || !Number.isSafeInteger(result.total) || result.total < 0
        || result.list.length !== Math.max(0, Math.min(size, result.total - (number - 1) * size))) throw new Error(invalid)
      const records = result.list.map(read)
      pages = Math.max(1, Math.ceil(result.total / size))
      page = number
      list.replaceChildren(...records.map(row))
      node('memoryTotal').textContent = '共 ' + result.total + ' 条'
      node('memoryPage').textContent = page + ' / ' + pages
      empty.hidden = records.length > 0
      empty.textContent = page > pages ? '本页已空，请返回上一页。' : '还没有相关记忆。写下希望保留的做法吧。'
      node('memoryBody').scrollTop = 0
    } catch (error) {
      if (current()) empty.textContent = '列表暂时不可用，请点击刷新。'
      throw error
    }
  }

  const send = (method: string, body: object, path = 'memories') => request(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })

  function change(item: Rule, fields: { statusCode: number } | { ruleText: string } | null) {
    return run(async current => {
      const result = await send(fields ? 'PATCH' : 'DELETE', { versionNo: item.versionNo, ...fields }, 'memories/' + item.memoryId)
      if (!current()) return
      if (fields) {
        const updated = read(result)
        if (updated.memoryId !== item.memoryId || ('statusCode' in fields && fields.statusCode !== updated.statusCode)) {
          throw new Error(invalid)
        }
      } else if (result !== null) throw new Error(invalid)
      clearAction()
      say(!fields ? '已永久删除这条记忆。' : 'ruleText' in fields ? '已保存修改。'
        : fields.statusCode === codes.status.Disabled ? '已停用这条记忆。' : '这条记忆已生效。', true)
      const previousPage = !fields && list.childElementCount === 1 && page > 1
      await load(previousPage ? page - 1 : page, current)
    })
  }

  form.onsubmit = event => {
    event.preventDefault()
    void run(async current => {
      if (!text.value.trim() || Array.from(text.value).length > 2000) throw new Error('请输入 1 至 2000 字的本人原话。')
      const result = await send('POST', { text: text.value, eventId: newId(), sessionId })
      if (!current()) return
      if (!record(result) || typeof result.saved !== 'number' ||
        !Number.isSafeInteger(result.saved) || result.saved < 0) throw new Error(invalid)
      if (!result.saved) {
        say('没有新增记忆。请写清适用场景和希望长期保留的具体做法。')
        return
      }
      text.value = ''
      filter = undefined
      say('已保存 ' + result.saved + ' 项记忆。请核对适用范围和状态。', true)
      await load(1, current)
    })
  }
  actionForm.onsubmit = event => {
    event.preventDefault()
    if (!target || busy) return
    const ruleText = rule.value.trim()
    if (!removing && (!ruleText || ruleText.length > 120)) {
      node('memoryActionError').textContent = '请输入 1 至 120 字的规则。'
      return
    }
    void change(target, removing ? null : { ruleText })
  }
  for (const [control, kind] of filters) control.onclick = () => run(current => {
    filter = kind
    return load(1, current)
  })
  previous.onclick = () => run(current => load(page - 1, current))
  next.onclick = () => run(current => load(page + 1, current))
  button('memoryRefresh').onclick = () => run(current => load(page, current))
  button('memories').onclick = () => {
    if (!sessionId) return
    panel.showModal()
    void run(current => load(1, current))
  }
  button('memoryCancel').onclick = clearAction
  modal.oncancel = event => {
    event.preventDefault()
    if (!busy) clearAction()
  }
  const close = () => { clear(); panel.close() }
  panel.oncancel = event => { event.preventDefault(); close() }
  button('memoryClose').onclick = close
  return {
    start() { sessionId = newId() },
    reset() {
      sessionId = ''
      close()
    },
  }
}
