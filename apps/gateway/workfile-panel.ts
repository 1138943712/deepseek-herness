import { workData, type WorkTable } from '../../packages/contracts/workfile.ts'
import { workOffice } from './workfile-office.ts'
import { workPdf } from './workfile-pdf.ts'

export const workfileStyle = `
#workfileOpen{border:1px solid var(--line);display:flex;align-items:center;gap:5px}
#workfileOpen svg{width:16px;height:16px}
#workfilePanel{width:min(860px,100%);overflow:auto}
#workfilePanel .row{flex-wrap:wrap}
#workfilePanel>section:first-child{border-bottom:1px solid var(--line)}
#workfilePanel .wf-content{padding-top:12px;flex:1}
#workfilePanel .wf-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr));gap:10px}
#workfilePanel label{font-size:13px;margin:8px 0}
#workfilePanel select,#workfilePanel input{display:block;width:100%;font:inherit;font-weight:400;margin-top:5px;color:inherit;background:white;border-radius:8px;border:1px solid var(--line);padding:7px;height:38px}
#workfilePanel input[type=file]{padding:4px}
#workfilePanel p,#workfilePanel strong{overflow-wrap:anywhere}
#workfilePanel p{margin:6px 0;white-space:pre-wrap}
#workfilePanel small{display:block}
#workfilePanel .wf-top{padding:12px 16px;border-radius:10px;background:#f1f5fc}
#workfilePanel .wf-scroll{overflow:auto;max-height:36vh;margin:14px 0 9px;border:1px solid var(--line);border-radius:8px}
#workfilePanel table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px;text-align:left}
#workfilePanel td,#workfilePanel th{padding:8px 10px;border-bottom:1px solid var(--line);white-space:pre-wrap;min-width:88px;max-width:380px;overflow-wrap:anywhere;vertical-align:top}
#workfilePanel th{background:#f4f7fc;position:sticky;top:0}
#workfilePanel .wf-stats{background:#eff8f6;color:#155843;padding:10px 14px;border-radius:8px;margin:14px 0;font-variant-numeric:tabular-nums}
#workfilePanel .wf-stats p:first-child{font-weight:600;font-size:16px}
#workfileMessage{color:#ad332a}
#workfilePanel footer{padding:14px 0;gap:10px;flex-wrap:wrap;border:none}
#workfilePanel details{margin:12px 0}
#workfilePanel summary{cursor:pointer}
#workfilePanel .wf-agent{border-block-start:1px solid var(--line);padding-top:14px}
`

export const workfileButton = `<button type="button" id="workfileOpen" aria-haspopup="dialog" aria-controls="workfilePanel">
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 4h16v16H4zM4 10h16M10 10v10M4 15h16"/></svg>数据分析
</button>`

export const workfileMarkup = `
<dialog id="workfilePanel" aria-labelledby="workfileTitle">
 <section class="row spread"><h2 id="workfileTitle">文件与数据分析</h2><button class="quiet" id="workfileClose" aria-label="关闭文件与数据分析">×</button></section>
 <section class="wf-content">
  <div class="wf-top">
   <div class="row spread"><strong>在本机处理</strong><button id="workfileClear" hidden>清空本次文件</button></div>
   <label for="workfileInput">选择 Excel、CSV、Word 或文字版 PDF</label>
   <input type="file" id="workfileInput" accept=".xlsx,.csv,.docx,.pdf" autocomplete="off">
   <p id="workfileName"></p>
   <small>单文件 ≤ 5 MiB。仅保留在本页，换文件、刷新或退出账号后清空。</small>
   <small>Excel 读取可见工作表的原始值及公式缓存，首个非空行为表头。文档仅提取正文文字，不识别扫描件。</small>
  </div>
  <p id="workfileMessage" role="status"></p>
  <label id="workfileSwitch" hidden>工作表<select id="workfileSheet"></select></label>
  <form id="workfileQuery" autocomplete="off" hidden>
   <details id="workfileMap">
    <summary>核对销量、库存和成本列</summary>
    <div class="wf-fields">
     <label>上期销量<select id="workfilePrevious"></select></label>
     <label>本期销量<select id="workfileCurrent"></select></label>
     <label>库存数量<select id="workfileStock"></select></label>
     <label>单位成本（元）<select id="workfileUnitCost"></select></label>
    </div>
    <small>降幅 =（上期 − 本期）÷ 上期。库存金额 = 库存 × 单位成本。销量、库存按非负整数计算，成本最多 4 位小数。</small>
   </details>
   <div class="wf-fields" id="workfileFilters">
    <label>降幅至少（%）<input id="workfileDrop" inputmode="decimal" placeholder="如 20" maxlength="8"></label>
    <label>库存至少（件）<input id="workfileMinStock" inputmode="numeric" placeholder="不限" maxlength="15"></label>
    <label>库存金额至少（元）<input id="workfileMinCost" inputmode="decimal" placeholder="不限" maxlength="20"></label>
   </div>
   <div class="wf-fields">
    <label>包含关键词<input id="workfileKeyword" maxlength="128" placeholder="查找数据或正文"></label>
    <div class="row" style="align-self:end;margin-bottom:8px"><button id="workfileApply" type="submit" class="primary">应用条件</button><button type="button" id="workfileRestore">恢复全部</button></div>
   </div>
  </form>
  <div id="workfileResult" hidden>
   <div class="wf-stats" id="workfileStats" role="status"></div>
   <div class="wf-scroll" tabindex="0"><table aria-label="分析结果" id="workfileTable"></table></div>
   <div class="row spread"><button id="workfileBack">上一页</button><span id="workfilePage" class="muted"></span><button id="workfileNext">下一页</button></div>
   <footer><strong>全部匹配记录</strong>
    <button id="workfileExcel">Excel 明细</button><button id="workfileCsv">CSV 明细</button>
    <button id="workfileWord">Word 报告</button><button id="workfilePdf">PDF 报告</button>
   </footer>
   <div class="wf-agent">
    <h3>请 Agent 撰写报告</h3>
    <small>以下内容仅填入空白的聊天草稿，确认后由你发送。不会附带原文件、关键词、库存或成本。</small>
    <p id="workfilePrompt"></p>
    <button class="primary" id="workfileBrief">填入聊天草稿</button>
    <p id="workfileHint" role="status"></p>
   </div>
  </div>
 </section>
</dialog>`

type Data = ReturnType<typeof workData>
type Office = ReturnType<typeof workOffice>
type Pdf = ReturnType<typeof workPdf>

/** 文件与解析结果仅归属此页面的当前员工。reset 由网关会话失效处理统一调用。 */
function mountFiles(data: Data, office: Office, pdf: Pdf) {
  function get<T extends HTMLElement>(name: string, cls: new () => T): T {
    const node = document.getElementById('workfile' + name)
    if (!(node instanceof cls)) throw Error('无法初始化文件分析。')
    return node
  }
  const el = (name: string) => get(name, HTMLElement)
  const select = (name: string) => get(name, HTMLSelectElement)
  const input = (name: string) => get(name, HTMLInputElement)
  const button = (name: string) => get(name, HTMLButtonElement)
  const panel = get('Panel', HTMLDialogElement)
  const query = get('Query', HTMLFormElement)
  const file = input('Input')
  const message = el('Message')
  const roles = ['Previous', 'Current', 'Stock', 'UnitCost'] as const
  const links = new Set<string>()
  const size = 20
  let version = 0
  let output: ReturnType<Data['analyze']> | undefined
  let workbook: Awaited<ReturnType<Office['workbook']>> | undefined
  let table: WorkTable | undefined
  let isDocument = false
  let page = 0

  function invalidate() {
    output = undefined
    el('Result').hidden = true
    for (const key of ['Stats', 'Table', 'Page', 'Prompt', 'Hint']) el(key).replaceChildren()
    message.textContent = ''
  }
  function clear() {
    version++
    invalidate()
    query.reset()
    file.value = ''
    el('Name').textContent = ''
    file.disabled = false
    for (const role of [...roles, 'Sheet']) select(role).replaceChildren()
    for (const id of ['Clear', 'Query', 'Switch']) el(id).hidden = true
    for (const link of links) URL.revokeObjectURL(link)
    links.clear()
    table = workbook = undefined
  }
  function reset() { panel.close(); clear() }
  function render() {
    if (!output) return
    const pages = Math.max(1, Math.ceil(output.rows.length / size))
    const view = get('Table', HTMLTableElement)
    view.replaceChildren()
    const head = view.createTHead().insertRow()
    for (const column of output.columns) {
      const th = document.createElement('th')
      th.scope = 'col'
      th.textContent = column
      head.append(th)
    }
    const body = view.createTBody()
    for (const line of output.rows.slice(page * size, (page + 1) * size)) {
      const row = body.insertRow()
      for (const value of line) row.insertCell().textContent = value
    }
    if (!output.rows.length) {
      const empty = body.insertRow().insertCell()
      empty.textContent = '没有匹配的记录。可修改条件或恢复全部。'
      empty.colSpan = output.columns.length
    }
    view.parentElement?.scrollTo(0, 0)
    button('Back').disabled = page === 0
    button('Next').disabled = page + 1 === pages
    el('Page').textContent = '第 ' + (page + 1) + ' / ' + pages + ' 页'
  }
  function apply() {
    invalidate()
    if (!table) return
    const index = (name: string) => select(name).value === '' ? undefined : Number(select(name).value)
    try {
      output = data.analyze(table, {
        previous: index('Previous'), current: index('Current'), stock: index('Stock'), unitCost: index('UnitCost'),
        drop: input('Drop').value, minStock: input('MinStock').value, minCost: input('MinCost').value,
        keyword: input('Keyword').value,
      })
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : '请核对筛选条件。'
      return
    }
    if (isDocument) {
      const chars = output.rows.reduce((total, row) => total + Array.from(row[1].replace(/\s/gu, '')).length, 0)
      const stats = '匹配正文共 ' + chars + ' 个非空白字符。'
      output.summary.push(stats)
      output.brief += stats
    }
    for (const value of output.summary) {
      const paragraph = document.createElement('p')
      paragraph.textContent = value
      el('Stats').append(paragraph)
    }
    el('Prompt').textContent = output.brief + ' 请仅依据这些统计数字写一份简短分析报告，说明数据局限和下一步核查建议。'
    page = 0
    render()
    el('Result').hidden = false
  }

  function preview(inputTable: WorkTable) {
    table = inputTable
    const suggested = data.detect(table.columns)
    const defaults = [suggested.previous, suggested.current, suggested.stock, suggested.unitCost]
    for (const [i, role] of roles.entries()) {
      const menu = select(role)
      menu.replaceChildren(new Option('未指定', ''))
      table.columns.forEach((name, c) => menu.add(new Option((c + 1) + ' · ' + (name || '无标题'), String(c))))
      menu.value = String(defaults[i] ?? '')
    }
    query.hidden = false
    el('Map').hidden = el('Filters').hidden = isDocument
    get('Map', HTMLDetailsElement).open = !isDocument
    restore()
  }

  function restore() {
    for (const key of ['Keyword', 'Drop', 'MinStock', 'MinCost']) input(key).value = ''
    apply()
  }

  async function read(source?: File) {
    const current = ++version
    invalidate()
    table = undefined
    query.hidden = true
    message.textContent = '正在本机读取…'
    try {
      if (source) {
        if (!source.size || source.size > data.maxBytes) throw Error('请选择不超过 5 MiB 的非空文件。')
        const kind = source.name.match(/\.(csv|xlsx|docx|pdf)$/iu)?.[1].toLowerCase()
        if (!kind) throw Error('仅支持 .csv、.xlsx、.docx、.pdf 格式。')
        isDocument = kind === 'docx' || kind === 'pdf'
        const bytes = new Uint8Array(await source.arrayBuffer())
        if (current !== version) return
        if (kind === 'csv') return preview(data.csv(bytes))
        if (kind === 'xlsx') {
          const book = await office.workbook(bytes)
          if (current !== version) return
          workbook = book
          select('Sheet').replaceChildren(...book.names.map((name, i) => new Option(name, String(i))))
          el('Switch').hidden = book.names.length === 1
        } else {
          const paragraphs = kind === 'pdf' ? await pdf.read(bytes) : await office.documentText(bytes)
          if (current !== version) return
          return preview(data.table([['正文'], ...paragraphs.map(value => [value])], [0, ...paragraphs.map((_, i) => i + 1)]))
        }
      }
      if (!workbook) return
      const sheet = await workbook.read(Number(select('Sheet').value))
      if (current === version) preview(sheet)
    } catch (error) {
      if (current === version) {
        message.textContent = error instanceof Error && error.constructor === Error ? error.message : '读取失败。请检查文件格式或另存为普通文档。'
      }
    } finally {
      if (current === version) file.disabled = false
    }
  }

  function save(kind: 'csv' | 'xlsx' | 'pdf' | 'docx') {
    if (!output || !panel.open) return
    message.textContent = ''
    try {
      let blob: Blob
      if (kind === 'xlsx' || kind === 'csv') {
        const lines = [output.columns, ...output.rows]
        blob = kind === 'xlsx' ? office.xlsx(lines) : new Blob([data.csvText(lines)], { type: 'text/csv;charset=utf-8' })
      } else {
        const report = ['数据分析报告', ...output.summary, '匹配明细', output.columns.join('  |  '),
          ...output.rows.map(row => row.join('  |  '))]
        blob = kind === 'pdf' ? pdf.report(report) : office.docx(report)
      }
      const a = document.createElement('a')
      const url = URL.createObjectURL(blob)
      links.add(url)
      a.href = url
      a.download = '本地数据分析.' + kind
      a.click()
      window.setTimeout(() => { if (links.delete(url)) URL.revokeObjectURL(url) }, 1000)
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : '生成文件失败，请缩小筛选范围。'
    }
  }

  /** 仅由员工点击。与工作区原有输入法集成，不提交，不替换已有内容或引用已选图片。 */
  function draft() {
    if (!output || !panel.open) return
    const frame = document.querySelector<HTMLIFrameElement>('iframe#workspace')
    const doc = frame?.contentDocument
    const win = doc?.defaultView
    const editor = Array.from(doc?.querySelectorAll<HTMLElement>('[data-composer-input][contenteditable="true"]') ?? [])
      .find(item => !item.closest('[data-sidebar-chat]') && item.getClientRects().length > 0)
    const card = editor?.closest('[data-composer-card]')
    if (!doc || !win || !editor || editor.innerText.trim() || card?.querySelector('[data-image-ref]')) {
      el('Hint').textContent = '请先打开工作区并清空聊天草稿和参考图，或手动复制以上摘要。'
      return
    }
    const text = el('Prompt').textContent
    const current = version
    panel.close()
    const drawer = document.getElementById('drawer')
    if (drawer instanceof HTMLDialogElement) drawer.close()
    editor.focus()
    doc.getSelection()?.collapse(editor, 0)
    const clipboardData = new win.DataTransfer()
    clipboardData.setData('text/plain', text)
    editor.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    win.requestAnimationFrame(() => {
      if (version !== current || !editor.isConnected || editor.innerText.includes(text)) return
      el('Hint').textContent = '请手动复制以上摘要到聊天草稿。'
      if (!panel.open) panel.showModal()
    })
  }
  button('Open').onclick = () => panel.showModal()
  button('Close').onclick = () => panel.close()
  button('Clear').onclick = clear
  file.onchange = () => {
    const source = file.files?.[0]
    if (!source) return
    clear()
    el('Name').textContent = '当前文件 · ' + source.name
    file.disabled = true
    el('Clear').hidden = false
    void read(source)
  }
  select('Sheet').onchange = () => { void read() }
  query.oninput = () => {
    invalidate()
    message.textContent = '筛选条件已变更，请点击「应用条件」更新结果。'
  }
  query.onsubmit = event => { event.preventDefault(); apply() }
  button('Restore').onclick = restore
  button('Next').onclick = () => { page++; render() }
  button('Back').onclick = () => { page--; render() }
  button('Brief').onclick = draft
  button('Word').onclick = () => save('docx')
  button('Pdf').onclick = () => save('pdf')
  button('Excel').onclick = () => save('xlsx')
  button('Csv').onclick = () => save('csv')
  window.addEventListener('pagehide', reset)
  return { reset }
}

// 入口页面复用同一批纯函数，避免维护浏览器和测试两套算法。
export const workfileMount = `function () {
  const data = (${workData.toString()})()
  const office = (${workOffice.toString()})(data)
  const pdf = (${workPdf.toString()})(office)
  return (${mountFiles.toString()})(data, office, pdf)
}`
