interface ComposerPortal {
  request(path: string, init?: RequestInit, binary?: boolean): Promise<unknown>
  message(error: unknown): string
  record(value: unknown): value is Record<string, unknown>
}

/** 此函数独立运行在入口页面，工作区重载、会话切换和登出都销毁当前草稿的图片选择。 */
export function mountImageComposer({ request, record, message }: ComposerPortal, ratios: string[], limit: number, bytes: number) {
  type Ref = { id: string, url: string }
  const formats = ['image/png', 'image/jpeg', 'image/webp']
  let workspace: AbortController | undefined
  let pick: ((id: string, path: string) => boolean) | undefined

  /** 缩放时始终从原图取样。仅将去掉元数据的 PNG 发往当前员工素材库。 */
  async function normalize(file: File, signal: AbortSignal) {
    if (!formats.includes(file.type) || !file.size || file.size > 16 * 1024 * 1024) {
      throw Error('请选择 16 MiB 以内的 PNG、JPEG 或 WebP。')
    }
    const img = await createImageBitmap(file).catch(() => { throw Error('无法读取图片，请检查文件。') })
    const canvas = document.createElement('canvas')
    try {
      let scale = Math.min(1, 2048 / Math.max(img.width, img.height))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error('无法处理图片，请使用支持画布的浏览器。')
      for (let n = 0; n < 6; n++) {
        signal.throwIfAborted()
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
        if (!blob) break
        if (blob.size <= bytes) return blob
        scale *= Math.min(.85, Math.sqrt(bytes / blob.size) * .92)
      }
      throw Error('图片过大，请缩小后重试。')
    } finally {
      img.close()
      canvas.width = canvas.height = 0
    }
  }

  /** 历史消息保留原协议，显示时只折叠用户消息开头的参考编号。 */
  function fold(doc: Document, root: Element) {
    const walker = doc.createTreeWalker(root.querySelector('[data-message-bubble]') ?? root, NodeFilter.SHOW_TEXT)
    const text = walker.nextNode()
    const value = text?.nodeValue
    if (!text || !value) return
    const prefix = /^(?:【参考图 #[1-9]\d{0,11}】)+(?:【比例 \d+:\d+】)?/u.exec(value)?.[0]
    if (!prefix) return
    const count = prefix.match(/【参考图 /gu)?.length
    const ratio = /【比例 (\d+:\d+)】/u.exec(prefix)?.[1]
    text.nodeValue = '【' + count + ' 张参考图' + (ratio ? ' · ' + ratio : '') + '】' + value.slice(prefix.length)
  }

  function bind(doc: Document, session: AbortSignal) {
    workspace?.abort()
    const win = doc.defaultView
    if (!win || session.aborted) return
    const lifetime = new AbortController()
    workspace = lifetime
    session.addEventListener('abort', () => lifetime.abort(), { once: true, signal: lifetime.signal })
    win.addEventListener('pagehide', () => lifetime.abort(), { once: true, signal: lifetime.signal })
    const style = doc.createElement('style')
    style.textContent = `
      [data-image-composer]{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:0 12px;color:var(--dsw-alias-label-secondary,inherit);font:13px/1.4 system-ui,sans-serif}
      [data-image-composer][data-over]{outline:2px dashed #5283eb;border-radius:10px}
      [data-image-composer] :is(button,select){background:transparent;color:inherit;font:inherit;line-height:22px;border:1px solid var(--dsw-alias-border-l2,#8799b650);border-radius:8px;padding:1px 8px;cursor:pointer}
      [data-image-composer] :is(button,select):hover{background:var(--dsw-alias-interactive-bg-hover,#8799b61a)}
      [data-image-composer] :is(button,select):disabled{opacity:.55;cursor:default}
      [data-image-composer] select option{color:CanvasText;background:Canvas}
      [data-image-composer] [role=status]{font-size:12px;overflow-wrap:anywhere}
      [data-image-composer] [role=status][data-error]{color:#c25034}
      [data-image-composer] [hidden],[data-image-composer] :empty:not(input,img){display:none}
      [data-image-refs]{width:100%;display:flex;gap:6px;flex-wrap:wrap}
      [data-image-ref]{display:flex;align-items:center;font-size:12px;border-radius:8px;background:#8799b614}
      [data-image-ref] img{object-fit:cover;width:38px;height:38px;border-radius:7px}
      [data-image-ref] button{padding:0 6px;border:0;min-height:32px}
      [data-image-ref] button:last-child{font-size:17px}
      [data-image-ref]:first-child{color:var(--dsw-alias-label-primary,inherit);box-shadow:inset 0 0 0 1px #5987cd80}
    `
    doc.head.append(style)
    let editor: HTMLElement | null = null
    let sessionKey: string | undefined
    let draft: AbortController | undefined
    function refresh() {
      const next = Array.from(doc.querySelectorAll<HTMLElement>('[data-composer-card] [data-composer-input]'))
        .find(el => !el.closest('[data-sidebar-chat]') && el.getClientRects().length > 0) ?? null
      const key = next?.closest<HTMLElement>('[data-conversation-content],[data-conversation-session]')?.dataset.conversationSession
      if (next === editor && key === sessionKey) return
      draft?.abort()
      editor = next
      sessionKey = key
      const card = next?.closest<HTMLElement>('[data-composer-card]')
      if (!next || !card || !win) return
      draft = new AbortController()
      attach(win, doc, card, next, draft.signal)
    }
    const user = '[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"]'
    const observer = new MutationObserver(changes => {
      if (!editor?.isConnected || changes.some(change => change.type === 'attributes')) refresh()
      for (const change of changes) {
        const parent = change.target instanceof win.Element ? change.target : change.target.parentElement
        const row = parent?.closest(user)
        if (row) fold(doc, row)
        for (const child of change.addedNodes) {
          if (!(child instanceof win.Element)) continue
          if (child.matches(user)) fold(doc, child)
          child.querySelectorAll(user).forEach(row => fold(doc, row))
        }
      }
    })
    lifetime.signal.addEventListener('abort', () => {
      observer.disconnect()
      draft?.abort()
      style.remove()
    }, { once: true })
    doc.querySelectorAll(user).forEach(row => fold(doc, row))
    observer.observe(doc.body, { childList: true, characterData: true, subtree: true, attributeFilter: ['data-conversation-session', 'contenteditable'] })
    refresh()
  }

  function attach(win: Window & typeof globalThis, doc: Document, card: HTMLElement, editor: HTMLElement, signal: AbortSignal) {
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => {
      const item = doc.createElement(tag)
      item.textContent = text
      return item
    }
    const button = (label: string, action: () => void) => {
      const item = el('button', label)
      item.type = 'button'
      item.onclick = action
      return item
    }
    const bar = el('div')
    bar.dataset.imageComposer = ''
    const input = el('input')
    input.type = 'file'
    input.multiple = input.hidden = true
    input.accept = formats.join(',')
    input.dataset.imageUpload = ''
    const add = button('＋ 参考图', () => input.click())
    add.title = '选择、拖入或粘贴图片，最多 ' + limit + ' 张。请仅使用获准外发的素材。'
    const ratio = el('select')
    ratio.dataset.imageRatio = ''
    ratio.setAttribute('aria-label', '生图比例')
    for (const value of ['', ...ratios]) {
      const option = el('option', value || '自动比例')
      option.value = value
      ratio.append(option)
    }
    const list = el('div')
    list.dataset.imageRefs = ''
    const hint = el('span')
    hint.dataset.referenceHint = ''
    const status = el('span')
    status.setAttribute('role', 'status')
    const clear = button('清除提示', () => notice(''))
    clear.hidden = true
    bar.append(list, input, add, ratio, hint, status, clear)
    bar.addEventListener('mousedown', event => event.stopPropagation())
    card.prepend(bar)
    const refs: Ref[] = []
    let loading = false
    let sending = false
    let forwarding = false
    const capture = { signal, capture: true }

    function notice(text: string, error = false) {
      status.textContent = text
      status.toggleAttribute('data-error', error)
      clear.hidden = !error
    }
    function render() {
      add.disabled = loading || sending || refs.length >= limit
      ratio.disabled = sending
      hint.hidden = loading || sending || !refs.length
      hint.textContent = refs.length === 1
        ? '裂变默认出 2 张，可指定 1–5 张'
        : '可说「每件商品各做一张场景图」或「合成一张组合图」'
      list.replaceChildren()
      refs.forEach((ref, index) => {
        const item = el('div')
        item.dataset.imageRef = ref.id
        const thumb = el('img')
        thumb.src = ref.url
        thumb.alt = '参考图 ' + (index + 1)
        thumb.draggable = false
        const move = button(index ? '图 ' + (index + 1) + ' ←' : '主图', () => {
          if (index === 0) return
          refs.splice(index, 1)
          refs.splice(index - 1, 0, ref)
          render()
        })
        move.disabled = loading || sending || index === 0
        if (index) move.title = '将参考图 ' + (index + 1) + ' 向前移动'
        const remove = button('×', () => {
          URL.revokeObjectURL(ref.url)
          refs.splice(index, 1)
          notice('')
          render()
        })
        remove.disabled = loading || sending
        remove.setAttribute('aria-label', '移除参考图 ' + (index + 1))
        item.append(thumb, move, remove)
        list.append(item)
      })
    }
    function reset() {
      for (const ref of refs.splice(0)) URL.revokeObjectURL(ref.url)
      ratio.value = ''
      notice('')
    }
    signal.addEventListener('abort', () => { pick = undefined; reset(); bar.remove() }, { once: true })

    async function load(action: () => Promise<void>) {
      loading = true
      render()
      try {
        await action()
        if (!signal.aborted) notice('')
      } catch (error) {
        if (!signal.aborted) notice(message(error), true)
      } finally {
        loading = false
        if (!signal.aborted) render()
      }
    }
    pick = (id, path) => {
      if (signal.aborted || loading || sending || !editor.isContentEditable || !/^[1-9]\d{0,11}$/u.test(id)
        || !/^files\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(path)) return false
      const index = refs.findIndex(ref => ref.id === id)
      if (index >= 0) {
        refs.unshift(...refs.splice(index, 1))
        render()
      } else {
        if (refs.length >= limit) return false
        void load(async () => {
          notice('正在读取参考图…')
          const thumb = await request(path + '/thumbnail', { signal }, true)
          signal.throwIfAborted()
          if (!(thumb instanceof Blob) || !thumb.size || !thumb.type.startsWith('image/')) throw Error('无法读取参考图。')
          refs.unshift({ id, url: URL.createObjectURL(thumb) })
        })
      }
      win.requestAnimationFrame(() => { if (!signal.aborted) editor.focus() })
      return true
    }
    function upload(files: File[]) {
      if (signal.aborted || loading || sending || !files.length || !editor.isContentEditable) return
      if (files.length + refs.length > limit) return notice('最多 ' + limit + ' 张，请重新选择。', true)
      void load(async () => {
        for (const file of files) {
          notice('正在上传第 ' + (refs.length + 1) + ' 张…')
          const body = await normalize(file, signal)
          signal.throwIfAborted()
          const numbers = crypto.getRandomValues(new Uint32Array(2))
          const id = String(100000 + numbers[0] % 900000) + String(numbers[1] % 1000000).padStart(6, '0')
          const result = await request('assets/' + id, { method: 'POST', body, signal, headers: { 'Content-Type': 'image/png' } })
          signal.throwIfAborted()
          if (!record(result) || result.assetId !== id || result.byteSize !== body.size || typeof result.publicId !== 'string'
            || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(result.publicId)) throw Error('无法核对上传结果，请在文件中查看。')
          refs.push({ id, url: URL.createObjectURL(body) })
        }
      })
    }
    input.onchange = () => { upload(Array.from(input.files ?? [])); input.value = '' }
    const inside = (event: Event) => event.target instanceof win.Node && card.contains(event.target)
    const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
    // 原附件菜单也允许选图。纯图片统一进入受控素材库，文档等附件仍由工作区处理。
    win.addEventListener('change', event => {
      const source = event.target
      if (!inside(event) || source === input || !(source instanceof win.HTMLInputElement) || source.type !== 'file') return
      const files = Array.from(source.files ?? [])
      if (!files.length || !files.every(file => file.type.startsWith('image/'))) return
      stop(event)
      source.value = ''
      upload(files)
    }, capture)
    win.addEventListener('paste', event => {
      if (!inside(event)) return
      const files = Array.from(event.clipboardData?.files ?? [])
      if (files.some(file => file.type.startsWith('image/'))) { stop(event); upload(files) }
    }, capture)
    win.addEventListener('dragover', event => {
      if (!inside(event) || !event.dataTransfer?.types.includes('Files')) return
      stop(event)
      bar.dataset.over = ''
    }, capture)
    card.addEventListener('dragleave', () => delete bar.dataset.over, capture)
    win.addEventListener('drop', event => {
      delete bar.dataset.over
      if (!inside(event) || doc.querySelector('[role="dialog"][aria-modal="true"]')) return
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.some(file => file.type.startsWith('image/'))) return
      stop(event)
      // 拦截 drop 后，通知上游释放已在 dragenter 阶段显示的全屏拖放遮罩。
      win.dispatchEvent(new win.DragEvent('dragend'))
      upload(files)
    }, capture)

    // 通过编辑器公开的文本输入事件更新其内部草稿，不读写系统剪贴板。
    // 只有当前草稿未变且前缀已成功写入时，才转发一次发送点击。
    const frame = () => new Promise<void>(resolve => win.requestAnimationFrame(() => resolve()))
    // 模型菜单与发送键都带 aria-busy。菜单永远不能接管提交，发送目标不唯一时保留草稿。
    const action = 'button[aria-busy]:not([aria-haspopup]):not([aria-expanded])'
    const primary = () => {
      const buttons = card.querySelectorAll<HTMLButtonElement>(action)
      if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-busy') !== 'false') return
      return buttons[0]
    }
    async function send() {
      if (sending || loading || !clear.hidden || !editor.isContentEditable) return
      if (!primary()) return notice('发送键暂不可用，请稍后再试。')
      const text = editor.innerText
      if (!text.trim()) return notice('请写下图片要求。')
      if (/^\s*(?:【(?:参考图|比例)|\/)/u.test(text)) return notice('请移除手填参考编号、比例或斜杠命令后发送。')
      const prefix = refs.map(ref => '【参考图 #' + ref.id + '】').join('') + (ratio.value ? '【比例 ' + ratio.value + '】' : '')
      sending = true
      render()
      try {
        editor.focus()
        await frame()
        if (signal.aborted || editor.innerText !== text || !editor.isContentEditable) return
        const start = doc.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()
        if (!start) return notice('无法定位正文，请检查输入。')
        doc.getSelection()?.collapse(start, 0)
        doc.dispatchEvent(new win.Event('selectionchange'))
        const data = new win.DataTransfer()
        data.setData('text/plain', prefix)
        editor.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, cancelable: true, bubbles: true }))
        await frame()
        if (signal.aborted) return
        const submit = primary()
        if (!submit || editor.innerText !== prefix + text) return notice('未发送，请核对输入框中的要求和参考图。', true)
        forwarding = true
        submit.click()
        reset()
      } finally {
        forwarding = sending = false
        if (!signal.aborted) render()
      }
    }
    function intercept(event: Event) {
      if (forwarding || !(sending || loading || refs.length || ratio.value || !clear.hidden)) return
      stop(event)
      if (event instanceof win.KeyboardEvent && event.repeat) return
      void send().catch(() => { if (!signal.aborted) notice('未能确认发送，请检查对话。', true) })
    }
    win.addEventListener('click', event => {
      if (inside(event) && event.target instanceof win.Element && event.target.closest(action) && editor.innerText.trim()) intercept(event)
    }, capture)
    // 候选词确认和快捷键交还工作区。Safari 在 compositionend 后仍可能紧跟一次 Enter。
    let composingUntil = 0
    editor.addEventListener('compositionend', () => { composingUntil = Date.now() + 10 }, capture)
    win.addEventListener('keydown', event => {
      if (event.target !== editor || event.key !== 'Enter' || event.shiftKey || event.altKey || event.getModifierState('AltGraph')
        || (event.ctrlKey && event.metaKey) || event.isComposing || event.keyCode === 229 || Date.now() < composingUntil
        || editor.hasAttribute('data-composer-composing') || card.querySelector('[role="listbox"][aria-activedescendant]')) return
      intercept(event)
    }, capture)
    render()
  }

  return { bind, edit: (id: string, path: string) => pick?.(id, path) ?? false }
}
