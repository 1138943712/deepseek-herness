import { Reason } from '../../packages/contracts/enums.ts'
import type { mountImageMetrics } from './image-metrics.ts'
import { pngLimits } from '../../packages/contracts/assets.ts'
import { ImageEngine } from '../../packages/contracts/image-engine.ts'
import { portalUrl } from '../../packages/contracts/session.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage, imageModel,
  taskIdPattern, type isImageVersions } from '../../packages/contracts/image.ts'

export const imageCodes = {
  stage: ImageStage, result: ImageResult, input: ImageInputType, mode: ImageMode, model: imageModel, engine: ImageEngine,
  reason: Reason, uuid: taskIdPattern.source, referenceBytes: pngLimits.bytes,
  receiptPrefix: portalUrl + '#image-',
}

export const imageStyle = `
#images{display:flex;align-items:center;gap:5px;border:1px solid var(--line)}
#images svg{width:16px;height:16px}
#imagePanel{width:min(100%,510px)}
#imagePanel button:not(.quiet),#imagePreview button:not(.quiet){font-size:13px;padding:7px 12px}
#imagePanel .quiet{padding:4px 8px}
#imageRefresh{margin-left:auto;color:var(--blue);border:0}
#imageHelp{background:#f1f5ff;color:#2446a8;border-block:1px solid #dce5ff;padding-block:12px}
#imageHelp.error{background:#fff2f1;color:#9d2d35;border-color:#ffd9d9}
#imageHelp p,#imageExamples p{margin-top:4px;font-size:13px}
#imageBody{flex:1;min-height:0;padding-block:0;overflow:auto}
#imageExamples{padding:14px 0;border-bottom:1px solid var(--line)}
#imageExamples .row{gap:8px}
#imageExamples .example{background:#f6f8fc;padding:8px 10px;border-radius:10px;margin-top:8px}
#imageExamples .example span{flex:1;user-select:all;overflow-wrap:anywhere}
#imageExamples button{flex:none;color:var(--blue)}
#imageExamples summary{margin-top:10px;width:fit-content;color:var(--blue);cursor:pointer}
#imageAsset{flex:1;min-width:0;font:inherit;color:inherit;padding:8px;border-radius:8px;border:1px solid var(--line);background:white}
#imageReference .row{margin-top:8px}
#imageFeedback{color:var(--blue)}
#imageFeedback:empty{display:none}
#imageList{margin:0}
#imageList li{display:grid;grid-template-columns:92px 1fr;gap:14px;padding:20px 0;align-items:start}
#imageList li:last-child{border:0}
#imageList .thumb{width:92px;height:92px;border-radius:12px;overflow:hidden;background:#f1f4fa;display:grid;place-items:center;color:var(--muted);font-size:13px}
#imageList .thumb img{width:100%;height:100%;object-fit:contain;display:block}
#imageList .thumb svg{width:26px;height:26px}
#imageList .detail{min-width:0;overflow-wrap:anywhere}
#imageList .row{gap:5px;flex-wrap:wrap}
#imageList .mode{font-size:12px;padding:1px 6px;border-radius:5px;background:#edf2fa;color:#485975}
#imageList .live{background:#eaf1ff;color:#2446b8}
#imageList time{margin-left:auto;color:var(--muted);font-size:12px}
#imageList .state{font-size:14px;font-weight:550;margin:5px 0;color:#2446b8}
#imageList .available{color:#096650}
#imageList .blocked{color:#894709}
#imageList .failed{color:#ab2e39}
#imageList progress{display:block;width:100%;margin:7px 0;height:6px;accent-color:var(--blue)}
#imageList .meta{font-size:13px;color:var(--muted)}
#imageList summary{cursor:pointer;width:fit-content}
#imageList .number{font-size:12px;user-select:all;margin:3px 0}
#imageList .actions{margin-top:12px;gap:9px}
#imageList .actions button{margin:0}
#imageNotice{color:var(--muted);font-size:13px;padding:12px 0}
#imageNotice:empty{display:none}
#imageNotice.error{color:#ad3036}
#imageNotice:only-child{padding:36px 0;text-align:center}
#imagePreview{width:min(820px,calc(100% - 24px));height:fit-content;max-height:95dvh;border-radius:16px;margin:auto;overflow:auto}
#imageComparison{min-height:0;display:grid;grid-template-columns:minmax(0,1fr);gap:1px;background:var(--line)}
#imageComparison figure{margin:0;display:flex;min-height:0;flex-direction:column;background:#f6f8fc}
#imageFull,#imagePrior{min-height:0;height:min(62dvh,calc(100vw - 24px),820px);width:100%;object-fit:contain;display:block}
#imageFull:not([src]),#imagePrior:not([src]){visibility:hidden}
#imagePreview.comparing{width:min(1140px,calc(100% - 24px))}
#imagePreview.comparing #imageComparison{grid-template-columns:repeat(2,minmax(0,1fr))}
#imagePreview.comparing img:is(#imageFull,#imagePrior){height:min(55dvh,60vw)}
#imageComparison figcaption{display:flex;justify-content:center;align-items:center;height:42px;font-size:13px;background:white}
#imageCompareSource{max-width:90%;font:inherit;color:inherit;background:white;border-radius:8px;padding:4px 8px;border:1px solid var(--line)}
#imageCompareNotice{font-size:13px;text-align:center;color:var(--muted)}
#imagePreview .quiet{margin-left:auto}
#imagePreview .row{flex-wrap:wrap}
#imagePreview .preview-bar{padding-block:14px}
#imagePreview .preview-bar button{flex:none}
#imagePreview .preview-bar h2{font-size:17px}
#imagePreview .version-tools{padding-block:12px}
#imagePreview .version-tools h3{margin-right:auto}
#imageVersions{display:flex;gap:8px;overflow-x:auto;padding:5px;margin:5px -5px -5px}
#imagePreview #imageVersions button{flex:none;display:grid;gap:4px;padding:5px;min-width:76px;color:var(--muted)}
#imagePreview #imageVersions [aria-pressed]{width:82px;grid-template-columns:minmax(0,1fr)}
#imageVersions img{height:56px;width:100%;object-fit:contain;background:#f1f4fa;border-radius:5px}
#imagePreview #imageVersions [aria-pressed=true]{border-color:var(--blue);box-shadow:0 0 0 1px var(--blue);color:var(--blue);background:#eef3ff}
#imagePreviewNotice,#imageVersionNotice{font-size:13px;color:var(--muted);overflow-wrap:anywhere}
#imagePreviewNotice:not(:empty),#imageVersionNotice:not(:empty){margin-top:8px}
@media(max-height:540px){#imagePreview[open]{display:block}}
#list .asset-actions{margin-left:auto;display:flex;gap:5px}
#list .asset-actions button{white-space:nowrap;padding:5px 8px}
@media(max-width:470px){
  #images svg{display:none}
  #identity{max-width:17vw}
  #list .asset-actions{flex-direction:column}
  #imageList li{grid-template-columns:68px 1fr;gap:11px}
  #imageList .thumb{width:68px;height:68px}
}
@media(max-width:380px){header .brand svg,#identity{display:none}header .brand{margin-right:auto}}
@media(max-height:540px){#imagePanel[open]{display:block;overflow:auto}#imageBody{overflow:visible}}
`

export const imageMarkup = `
<dialog id="imagePanel" aria-labelledby="imageHeading">
  <section class="row">
    <h2 id="imageHeading">我的生图</h2>
    <button id="imageRefresh">刷新</button>
    <button class="quiet" id="imageClose" aria-label="关闭生图面板">×</button>
  </section>
  <section id="imageHelp" role="status" aria-atomic="true" hidden>
    <h3 id="imageMode"></h3>
    <p id="imageCost"></p>
  </section>
  <section id="imageBody">
    <div id="imageMetrics"></div>
    <div id="imageExamples" hidden>
      <h3>复制例句，粘贴到对话里发送</h3>
      <div class="row example">
        <span id="imageScenePrompt">帮我画一只橘猫</span>
        <button id="imageSceneCopy" aria-label="复制绘画例句">复制</button>
      </div>
      <div class="row example">
        <span id="imageTextPrompt">生成一张白色水杯主图</span>
        <button id="imageTextCopy" aria-label="复制文生图例句">复制</button>
      </div>
      <details id="imageReference">
        <summary>用我的素材作参考图</summary>
        <p class="muted">在对话框选择、拖入或粘贴获准外发的参考图，首张为主图。也可从下方选一张已有素材复制例句。</p>
        <div class="row">
          <select id="imageAsset" aria-label="选择参考素材编号" disabled></select>
          <button id="imageMoreAssets" hidden>更多素材</button>
        </div>
        <div id="imageWithAsset" class="row example" hidden>
          <span id="imageReferencePrompt"></span>
          <button id="imageReferenceCopy" aria-label="复制参考图生图例句">复制</button>
        </div>
      </details>
      <p id="imageFeedback" role="status"></p>
    </div>
    <ul id="imageList" aria-label="生图任务"></ul>
    <p id="imageNotice" role="status"></p>
  </section>
  <footer class="spread">
    <span class="muted" id="imagePage"></span>
    <button id="imageAll" hidden>查看全部任务</button>
    <button id="imageEarlier" hidden>更早的任务</button>
  </footer>
</dialog>
<dialog id="imagePreview" aria-labelledby="imageTitle">
  <section class="row preview-bar">
    <h2 id="imageTitle">成品预览</h2>
    <button class="quiet" id="imagePreviewClose" aria-label="关闭成品预览">×</button>
  </section>
  <div id="imageComparison">
    <figure id="imageCompareLeft" hidden>
      <img id="imagePrior" alt="对比版本">
      <p id="imageCompareNotice" role="status"></p>
      <figcaption><select id="imageCompareSource" aria-label="对比版本"></select></figcaption>
    </figure>
    <figure>
      <img id="imageFull" alt="本人的生图成品">
      <figcaption id="imageSelectedLabel" hidden></figcaption>
    </figure>
  </div>
  <section class="version-tools">
    <div class="row">
      <h3>历史版本</h3>
      <button id="imageVersionCompare" hidden>对比版本</button>
      <button id="imageVersionDownload" disabled>下载</button>
      <button id="imageVersionCopy" disabled>复制为参考图</button>
      <button id="imageVersionEdit" class="primary" disabled>继续编辑</button>
    </div>
    <p id="imagePreviewNotice" role="status"></p>
    <div id="imageVersions" role="group" aria-label="切换图片版本"></div>
    <p id="imageVersionNotice" role="status"></p>
  </section>
</dialog>`

interface Portal {
  get<T extends HTMLElement>(id: string, type: new () => T): T
  request(path: string, init?: RequestInit, binary?: boolean): Promise<unknown>
  copyText(text: string): Promise<void>
  edit(assetId: string, path: string): boolean
  metrics?: ReturnType<typeof mountImageMetrics>
  checkVersions: typeof isImageVersions
  message(error: unknown): string
  record(data: unknown): data is Record<string, unknown>
}

/** 浏览器只读展示。任务号取自本机链接，文件标识必须来自当前账号的最新任务快照。 */
export function mountImagePanel({ get, request, message, record, copyText, checkVersions, edit, metrics }: Portal, codes: typeof imageCodes) {
  const node = (id: string) => get(id, HTMLElement)
  const button = (id: string) => get(id, HTMLButtonElement)
  const panel = get('imagePanel', HTMLDialogElement)
  const preview = get('imagePreview', HTMLDialogElement)
  const full = get('imageFull', HTMLImageElement)
  const versions = node('imageVersions')
  const previewNotice = node('imagePreviewNotice')
  const versionNotice = node('imageVersionNotice')
  const copyVersion = button('imageVersionCopy')
  const saveVersion = button('imageVersionDownload')
  const editVersion = button('imageVersionEdit')
  const compare = button('imageVersionCompare')
  const compareSource = get('imageCompareSource', HTMLSelectElement)
  const prior = get('imagePrior', HTMLImageElement)
  const compareNotice = node('imageCompareNotice')
  const selectedLabel = node('imageSelectedLabel')
  const list = node('imageList')
  const notice = node('imageNotice')
  const earlier = button('imageEarlier')
  const all = button('imageAll')
  const refresh = button('imageRefresh')
  const examples = node('imageExamples')
  const reference = get('imageReference', HTMLDetailsElement)
  const asset = get('imageAsset', HTMLSelectElement)
  const more = button('imageMoreAssets')
  const feedback = node('imageFeedback')
  const uuid = new RegExp(codes.uuid)
  const invalid = '无法核对任务状态，请刷新原任务，勿重复生成。'
  const { stage, result, mode, input, reason, engine } = codes
  const urls = new Set<string>()
  let active = false
  let generation = 0
  let timer = 0
  let rounds = 0
  let next: string | null = null
  let cursor: string | null = null
  let target = ''
  let previewRequest: AbortController | undefined
  let selectedRequest: AbortController | undefined
  let compareRequest: AbortController | undefined
  // 模式和素材请求独立于任务进度轮询。注销、关闭或刷新后，迟到的数据不得恢复旧选择。
  let guide = 0

  function resetGuide() {
    guide++
    examples.hidden = true
    reference.open = false
    asset.replaceChildren()
    asset.disabled = true
    more.hidden = node('imageWithAsset').hidden = true
    node('imageHelp').className = ''
    node('imageHelp').hidden = true
    node('imageMode').textContent = node('imageCost').textContent = ''
    node('imageReferencePrompt').textContent = feedback.textContent = ''
  }
  async function loadMode() {
    resetGuide()
    const version = guide
    try {
      const data = await request('image-tasks/mode')
      if (guide !== version) return
      if (!record(data) || Object.keys(data).length !== 1 ||
        data.executionModeCode !== mode.Live && data.executionModeCode !== mode.Mock) throw Error(invalid)
      if (data.executionModeCode === mode.Mock) {
        node('imageHelp').hidden = false
        node('imageMode').textContent = '模拟生图'
        node('imageCost').textContent = '仅演示流程，不调用生图服务商，不产生生图费用。'
      }
      examples.hidden = false
    } catch {
      if (guide !== version) return
      node('imageHelp').className = 'error'
      node('imageHelp').hidden = false
      node('imageMode').textContent = '未能确认生图模式'
      node('imageCost').textContent = '新指令可能产生费用，请先点「刷新」核对。仍可查看已有任务。'
    }
  }
  async function assets(pageNum: number) {
    const version = guide
    const size = 100
    more.disabled = true
    if (pageNum === 1) asset.add(new Option('正在读取素材…', ''))
    try {
      const data = await request('assets?pageNum=' + pageNum + '&pageSize=' + size)
      if (guide !== version) return
      if (!record(data) || data.pageNum !== pageNum || data.pageSize !== size || !integer(data.total) ||
        data.total < 0 || !Array.isArray(data.list) || data.list.length !== Math.min(size, Math.max(0, data.total - (pageNum - 1) * size))) {
        throw Error(invalid)
      }
      const options: HTMLOptionElement[] = []
      for (const item of data.list) {
        if (!record(item) || typeof item.assetId !== 'string' || !/^[1-9]\d{0,11}$/u.test(item.assetId) ||
          !integer(item.byteSize) || item.byteSize < 1 || !integer(item.width) || !integer(item.height)) throw Error(invalid)
        if (item.byteSize <= codes.referenceBytes) {
          options.push(new Option('#' + item.assetId + ' · ' + item.width + ' × ' + item.height, item.assetId))
        }
      }
      asset.append(...options)
      asset.disabled = asset.options.length === 1
      asset.options[0].text = asset.disabled ? '暂无符合大小要求的素材' : '选择参考素材编号'
      more.hidden = pageNum * size >= data.total
      more.disabled = false
      more.onclick = () => assets(pageNum + 1)
    } catch {
      if (guide !== version) return
      more.hidden = true
      if (pageNum === 1) asset.replaceChildren(new Option('素材读取失败', ''))
      feedback.textContent = '未能读取素材，请点「刷新」后重新选择。'
    }
  }
  reference.ontoggle = () => {
    if (reference.open && !examples.hidden && !asset.options.length) void assets(1)
  }
  asset.onchange = () => {
    const id = asset.value
    const chosen = /^[1-9]\d{0,11}$/u.test(id)
    node('imageWithAsset').hidden = !chosen
    node('imageReferencePrompt').textContent = chosen ? '【参考图 #' + id + '】用这张图生成一张商品主图' : ''
    feedback.textContent = ''
  }
  async function copy(id: string) {
    const version = guide
    const text = node(id).textContent
    if (examples.hidden || !text) return
    try {
      await copyText(text)
      if (version === guide) feedback.textContent = '已复制，尚未发送。请在对话里粘贴并核对。'
    } catch {
      if (version === guide) feedback.textContent = '请手动选中例句复制，再粘贴到对话里。'
    }
  }
  button('imageSceneCopy').onclick = () => copy('imageScenePrompt')
  button('imageTextCopy').onclick = () => copy('imageTextPrompt')
  button('imageReferenceCopy').onclick = () => copy('imageReferencePrompt')

  function clearComparison() {
    compareRequest?.abort()
    prior.removeAttribute('src')
    compareSource.replaceChildren()
    selectedLabel.hidden = node('imageCompareLeft').hidden = true
    selectedLabel.textContent = compareNotice.textContent = ''
    compare.textContent = '对比版本'
    preview.classList.toggle('comparing', false)
  }
  function clearPreview() {
    previewRequest?.abort()
    selectedRequest?.abort()
    full.removeAttribute('src')
    versions.replaceChildren()
    clearComparison()
    compare.hidden = true
    compareSource.onchange = compare.onclick = null
    editVersion.disabled = copyVersion.disabled = saveVersion.disabled = true
    editVersion.onclick = copyVersion.onclick = saveVersion.onclick = null
    versionNotice.textContent = previewNotice.textContent = ''
    node('imageTitle').textContent = '成品预览'
    preview.close()
  }
  function clearRows() {
    metrics?.clearRows()
    generation++
    window.clearTimeout(timer)
    urls.forEach(url => URL.revokeObjectURL(url))
    urls.clear()
    list.replaceChildren()
    notice.textContent = node('imagePage').textContent = ''
    earlier.hidden = all.hidden = true
    panel.setAttribute('aria-busy', 'false')
  }
  function close() {
    resetGuide()
    clearRows()
    metrics?.close()
    clearPreview()
    if (target && location.hash === '#image-' + target) history.replaceState(null, '', '/portal')
    cursor = next = null
    target = ''
    panel.close()
  }
  function say(text: string, error = false) {
    notice.classList.toggle('error', error)
    notice.textContent = text
  }
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', style = '') {
    const el = document.createElement(tag)
    el.className = style
    el.textContent = text
    return el
  }
  function state(task: Record<string, unknown>) {
    const s = task.stageCode, r = task.resultCode
    const stop = (title: string, color = 'blocked') => ({ title, color, poll: false, available: false })
    const wait = (title: string) => ({ title, color: '', poll: true, available: false })
    if (task.engineCode === engine.Local) {
      if (task.frozenAt) return stop('本地换背景已冻结')
      if (s === stage.Registered && r === null) return wait('正在本地更换背景')
      if (s === stage.Finished && r === result.Failed) {
        const cue = task.failureCode === reason.UnsupportedImageOptions
          ? '无法准确分离主体和背景。请换用纯色底图或透明背景的 PNG。'
          : '本地换背景失败，请检查原图是否可用。'
        return stop(cue + '未向 Grsai 提交生图请求。', 'failed')
      }
      if (s !== stage.Finished || r !== result.Success) return stop('未知状态')
    }
    if (task.frozenAt) return stop('已冻结，不会自动提交')
    if (s === stage.Registered && r === null) return wait('正在优化画面描述')
    if (s === stage.Submitting && r === null) return wait('正在提交生图请求')
    if (s === stage.Checking && r === result.Unknown && !task.isReconciling && task.executionModeCode === mode.Live
      && time(task.reviewedAt)) return stop('已核对 · 未查到原单或扣费记录')
    if (s === stage.Checking && r === result.Unknown)
      return task.isReconciling ? wait('正在核对原任务，请勿重复生成') : stop('结果待人工核对，请保留任务号，勿重复生成')
    if (s === stage.Checking && r === null)
      return wait('正在生成图片' + (integer(task.progress) && task.progress > 0 ? ' · ' + task.progress + '%' : ''))
    if (s === stage.Archiving && r === null)
      return task.archivePaused ? stop('图片已生成，下载暂时中断。等待补归档，请勿重复生成。') : wait('成品归档中')
    if (s === stage.Finished && r === result.Failed) {
      if (task.failureCode === reason.OverLimit) return stop('未提交，额度不足', 'failed')
      if (task.failureCode === reason.LimitUnavailable) return stop('未提交，暂时无法核算额度', 'failed')
      if (task.failureCode === reason.Unavailable) return stop('生图服务连接失败，未提交', 'failed')
      return stop('生图失败，原因码 ' + task.failureCode, 'failed')
    }
    if (s === stage.Finished && r === result.Success)
      return { title: '正在核对成品访问权限…', color: '', poll: false, available: true }
    return stop('未知状态')
  }
  function time(value: unknown): value is string {
    return typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/u.test(value) && Number.isFinite(Date.parse(value))
  }
  function integer(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value)
  }
  function read(task: unknown) {
    if (!record(task) || typeof task.taskId !== 'string' || !uuid.test(task.taskId) || !time(task.createdAt)
      || !integer(task.stageCode) || !(task.resultCode === null || integer(task.resultCode))
      || !integer(task.executionModeCode) || !integer(task.inputTypeCode) || task.modelId !== codes.model
      || !integer(task.progress) || task.progress < 0 || task.progress > 100 || typeof task.isReconciling !== 'boolean'
      || task.isReconciling && task.stageCode !== stage.Checking
      || Object.hasOwn(task,'archivePaused') && (task.archivePaused!==true || task.stageCode!==stage.Archiving || task.resultCode!==null)
      || task.frozenAt !== null && !(task.stageCode === stage.Registered && task.resultCode === null && time(task.frozenAt))
      || (task.resultCode === result.Failed ? !integer(task.failureCode) || task.failureCode <= 0 : task.failureCode !== null)
      || !Array.isArray(task.memoryRefs) || task.memoryRefs.length > 9) throw Error(invalid)
    const refs = task.memoryRefs.map((ref: unknown) => {
      if (!record(ref) || typeof ref.memoryId !== 'string' || !/^[1-9]\d{0,18}$/u.test(ref.memoryId)
        || !integer(ref.versionNo) || ref.versionNo < 1) throw Error(invalid)
      return '#' + ref.memoryId + ' · 第 ' + ref.versionNo + ' 版'
    })
    const local = task.engineCode === engine.Local
    if (local && (task.inputTypeCode !== input.Reference || task.executionModeCode !== mode.Live)) throw Error(invalid)
    if (!local && task.engineCode !== undefined && task.engineCode !== engine.Provider) {
      return { id: task.taskId, kind: '任务', label: '', local, when: task.createdAt, status: state({}), refs: [],
        progress: 0, live: false, assetId: '', path: '' }
    }
    const kind = local ? '换背景' : task.inputTypeCode === input.Text ? '文生图' : task.inputTypeCode === input.Reference ? '参考图生图' : ''
    const label = local ? '本地' : task.executionModeCode === mode.Live ? '真实' : task.executionModeCode === mode.Mock ? '模拟' : ''
    const status = kind && label ? state(task) : state({})
    const { publicId, assetId } = task
    if (status.available ? typeof publicId !== 'string' || !uuid.test(publicId) ||
      typeof assetId !== 'string' || !/^[1-9]\d{0,11}$/u.test(assetId) : publicId !== null || assetId !== null) throw Error(invalid)
    const progress = task.stageCode === stage.Checking && task.resultCode === null ? task.progress : 0
    return { id: task.taskId, kind, label, local, when: task.createdAt, status, refs, progress,
      live: task.executionModeCode === mode.Live, assetId: typeof assetId === 'string' ? assetId : '',
      path: status.available ? 'files/' + publicId : '' }
  }

  type Task = ReturnType<typeof read>

  /** 对话中的回执只读原单。切换会话、移除消息或退出时停止轮询并释放私有图片。 */
  function showInline(marker: HTMLElement, id: string, signal: AbortSignal) {
    const doc = marker.ownerDocument
    const card = doc.createElement('span')
    card.dataset.imageTask = id
    card.style.cssText = 'display:block;min-width:0;max-width:460px;margin:10px 0 14px;line-height:1.6;overflow-wrap:anywhere'
    const heading = doc.createElement('span')
    heading.setAttribute('role', 'status')
    heading.style.cssText = 'display:block;font-size:14px;font-variant-numeric:tabular-nums'
    const ordinal = doc.createElement('span')
    ordinal.style.cssText = 'font-weight:600'
    const status = doc.createElement('span')
    status.style.opacity = '.85'
    heading.append(ordinal, status)
    status.textContent = '正在查询生图进度…'
    // 等待和成品共用同一块画布。光影往返移动，阶段变化时不重启动画。
    const surface = doc.createElement('span')
    const canvas = 'display:block;width:100%;aspect-ratio:1;overflow:hidden;border-radius:14px;margin-top:9px'
    surface.style.cssText = canvas + ';position:relative;background:rgba(132,144,166,.09)'
    surface.setAttribute('aria-hidden','true')
    const glow = doc.createElement('span')
    glow.style.cssText = 'position:absolute;inset:-38%;background:' +
      'radial-gradient(ellipse at 26% 37%,rgba(137,183,227,.46),transparent 44%),' +
      'radial-gradient(ellipse at 70% 63%,rgba(248,190,153,.42),transparent 43%),' +
      'radial-gradient(ellipse at 57% 30%,rgba(189,162,232,.36),transparent 46%)'
    surface.append(glow)
    const reduced = doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches
    const animation = reduced ? undefined : glow.animate([
      {transform:'translate(-9%, -6%) rotate(-12deg)'},
      {transform:'translate(9%, 6%) rotate(18deg)'},
    ], {duration:3600,iterations:Infinity,direction:'alternate',easing:'ease-in-out'})
    const bar = doc.createElement('span')
    bar.style.cssText = 'position:absolute;bottom:0;left:0;height:3px;background:rgba(65,105,177,.65);width:0%'
    if (!reduced) bar.style.transition = 'width .4s ease-out'
    surface.append(bar)
    card.append(heading, surface)
    marker.before(card)
    let timer = 0
    let url = ''
    let failures = 0
    function release() {
      window.clearTimeout(timer)
      animation?.cancel()
      if (url) URL.revokeObjectURL(url)
      url = ''
    }
    signal.addEventListener('abort', () => { release(); card.remove() }, { once: true })
    async function refresh() {
      if (signal.aborted) return
      try {
        const task = read(await request('image-tasks/' + id, { signal }))
        if (signal.aborted) return
        if (task.id !== id) throw Error(invalid)
        status.textContent = task.status.title
        bar.style.width = task.progress + '%'
        if (!task.status.poll && !task.status.available) {
          animation?.cancel()
          surface.remove()
        }
        if (task.status.available) {
          const blob = await request(task.path + '/preview', { signal }, true)
          if (signal.aborted) return
          if (!(blob instanceof Blob) || !blob.size || !blob.type.startsWith('image/')) throw Error(invalid)
          const img = doc.createElement('img')
          img.alt = '本次生成的图片'
          img.style.cssText = canvas + ';height:auto;object-fit:contain'
          url = URL.createObjectURL(blob)
          img.src = url
          await img.decode()
          if (signal.aborted) return
          status.textContent = task.local ? '已生成 · 本地换背景' : task.live ? '已生成' : '模拟成品'
          animation?.cancel()
          const enlarge = doc.createElement('button')
          enlarge.type = 'button'
          enlarge.setAttribute('aria-label', '查看成品和历史版本')
          enlarge.style.cssText = 'display:block;background:none;border:0;padding:0;width:100%;cursor:zoom-in'
          enlarge.append(img)
          enlarge.onclick = () => showPreview(task, signal)
          surface.replaceWith(enlarge)
          const revise = doc.createElement('button')
          revise.type = 'button'
          revise.textContent = '继续编辑'
          revise.style.cssText = 'display:block;border:1px solid #8799b655;color:inherit;background:none;border-radius:8px;padding:5px 12px;margin-top:8px;font-size:13px;cursor:pointer'
          revise.onclick = () => {
            if (signal.aborted) return
            status.textContent = edit(task.assetId, task.path) ? '已设为主参考图' : '请先打开可用的对话输入框。'
          }
          const review = doc.createElement('div')
          review.dataset.imageReview = id
          card.append(revise, review)
          if (task.live) metrics?.review(review, task.id, signal, task.local)
        }
        failures = 0
        if (task.status.poll) timer = window.setTimeout(refresh, task.local ? 1000 : 3000)
      } catch (error) {
        if (signal.aborted) return
        release()
        surface.remove()
        status.textContent = message(error)
        if (record(error) && (error.code === 40401 || error.code === 40301)) return
        if (++failures <= 3) {
          card.append(surface)
          animation?.play()
          timer = window.setTimeout(refresh, 4000)
        }
      }
    }
    void refresh()
    // 同一条回复可逐段出现，更新序号时保留已在进行的查单、预览和质检。
    function position(index: number) {
      const label = index ? '第 ' + index + ' 张 · ' : ''
      if (ordinal.textContent !== label) ordinal.textContent = label
    }
    return { card, position }
  }

  async function download(path: string, expected: number) {
    const blob = await request(path, {}, true)
    if (generation !== expected) return
    if (!(blob instanceof Blob) || !blob.size) throw Error(invalid)
    return URL.createObjectURL(blob)
  }

  function save(url: string, assetId: string) {
    const anchor = element('a')
    anchor.download = 'image-' + assetId + '.png'
    anchor.href = url
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  /** 预览独立于任务列表轮询。切换版本只取消正在读取的大图，关窗时再撤销所有缩略图。 */
  function showPreview(task: Task, owner?: AbortSignal) {
    if (!active || !task.path || owner?.aborted) return
    clearPreview()
    previewRequest = new AbortController()
    const { signal } = previewRequest
    owner?.addEventListener('abort', clearPreview, { once: true, signal })
    preview.showModal()
    let selected = task.id
    const choices = new Map<string, HTMLButtonElement>()
    const sources = new Map<string, { path: string, version: number, parent: number | null }>()
    const moreVersions = element('button', '更早版本')

    async function loadImage(img: HTMLImageElement, path: string, lifetime: AbortSignal) {
      const file = await request(path, { signal: lifetime }, true)
      lifetime.throwIfAborted()
      if (!(file instanceof Blob) || !file.size || !file.type.startsWith('image/')) throw Error(invalid)
      const url = URL.createObjectURL(file)
      lifetime.addEventListener('abort', () => URL.revokeObjectURL(url), {once: true})
      img.src = url
      await img.decode()
      lifetime.throwIfAborted()
    }

    async function showPrior() {
      compareRequest?.abort()
      compareRequest = new AbortController()
      const current = compareRequest.signal
      prior.removeAttribute('src')
      const source = sources.get(compareSource.value)
      if (!source || signal.aborted) return
      compareNotice.textContent = '正在加载…'
      try {
        await loadImage(prior, source.path + '/preview', current)
        if (!current.aborted) compareNotice.textContent = ''
      } catch {
        if (current.aborted) return
        prior.removeAttribute('src')
        compareNotice.textContent = '无法读取该版本'
      }
    }
    function compareVersions() {
      const current = sources.get(selected)
      const previous = compareSource.value
      const alternatives = [...sources].filter(([id]) => id !== selected)
      const parent = alternatives.find(([, item]) => item.version === current?.parent)
      compareSource.replaceChildren()
      for (const [id, item] of alternatives) {
        const option = element('option', '第 ' + item.version + ' 版')
        option.value = id
        compareSource.append(option)
      }
      selectedLabel.textContent = current ? '当前 · 第 ' + current.version + ' 版' : '当前成品'
      selectedLabel.hidden = node('imageCompareLeft').hidden = false
      compare.textContent = '退出对比'
      preview.classList.toggle('comparing', true)
      if (previous && previous !== selected && sources.has(previous)) {
        compareSource.value = previous
        return
      }
      if (parent) compareSource.value = parent[0]
      void showPrior()
    }
    compareSource.onchange = showPrior
    compare.onclick = () => selectedLabel.hidden ? compareVersions() : clearComparison()

    async function select(id: string, path: string, assetId: string, title: string) {
      selectedRequest?.abort()
      selectedRequest = new AbortController()
      const current = selectedRequest.signal
      choices.get(selected)?.setAttribute('aria-pressed', 'false')
      selected = id
      choices.get(id)?.setAttribute('aria-pressed', 'true')
      full.removeAttribute('src')
      editVersion.disabled = copyVersion.disabled = saveVersion.disabled = true
      if (!selectedLabel.hidden) compareVersions()
      node('imageTitle').textContent = title
      previewNotice.textContent = '正在加载图片…'
      try {
        await loadImage(full, path + '/preview', current)
        if (current.aborted) return
        previewNotice.textContent = ''
        editVersion.disabled = copyVersion.disabled = saveVersion.disabled = false
      } catch {
        if (!current.aborted) {
          full.removeAttribute('src')
          previewNotice.textContent = '暂时无法读取图片，请重新选择版本。'
        }
        return
      }
      editVersion.onclick = () => {
        if (current.aborted) return
        if (edit(assetId, path)) close()
        else previewNotice.textContent = '请检查对话输入框是否可用，或先移除多余的参考图。'
      }
      copyVersion.onclick = async () => {
        const token = '【参考图 #' + assetId + '】'
        try {
          await copyText(token)
          if (!current.aborted) previewNotice.textContent = '已复制参考编号，请粘贴到对话里并写上修改要求。'
        } catch {
          if (!current.aborted) previewNotice.textContent = '请手动复制' + token + '，粘贴到对话里并写上修改要求。'
        }
      }
      saveVersion.onclick = async () => {
        saveVersion.disabled = true
        try {
          const file = await request(path + '/download', { signal: current }, true)
          if (current.aborted) return
          if (!(file instanceof Blob) || !file.size) throw Error(invalid)
          save(URL.createObjectURL(file), assetId)
        } catch (error) {
          if (!current.aborted) previewNotice.textContent = message(error)
        } finally { if (!current.aborted) saveVersion.disabled = false }
      }
    }

    async function loadVersions(after = '') {
      moreVersions.disabled = true
      versionNotice.textContent = '正在读取版本…'
      try {
        const suffix = after ? '?cursor=' + encodeURIComponent(after) : ''
        const page = await request('image-tasks/' + task.id + '/versions' + suffix, { signal })
        if (signal.aborted) return
        if (!checkVersions(page) || page.items.some(item => choices.has(item.taskId))) throw Error(invalid)
        const origin = page.items.find(item => item.taskId === task.id)
        if (origin && (origin.assetId !== task.assetId || 'files/' + origin.publicId !== task.path ||
          (origin.executionModeCode === mode.Live) !== task.live)) throw Error(invalid)
        versionNotice.textContent = !page.items.length && !after ? '暂无历史版本' : ''
        for (const item of page.items) {
          const path = 'files/' + item.publicId
          const version = '第 ' + item.versionNo + ' 版'
          const title = (item.executionModeCode === mode.Mock ? '模拟 · ' : '') + version +
            (item.parentVersionNo ? ' · 基于第 ' + item.parentVersionNo + ' 版' : '')
          const control = element('button', version)
          const thumb = element('img')
          thumb.alt = ''
          control.prepend(thumb)
          control.title = title
          control.setAttribute('aria-pressed', String(selected === item.taskId))
          control.onclick = () => select(item.taskId, path, item.assetId, title)
          choices.set(item.taskId, control)
          sources.set(item.taskId, { path, version: item.versionNo, parent: item.parentVersionNo })
          versions.append(control)
          if (selected === item.taskId) node('imageTitle').textContent = title
          void loadImage(thumb, path + '/thumbnail', signal).catch(() => {
            if (!signal.aborted) thumb.alt = '无预览'
          })
        }
        compare.hidden = sources.size < 2
        if (!selectedLabel.hidden) compareVersions()
        const next = page.nextCursor
        moreVersions.remove()
        if (next) {
          moreVersions.textContent = '更早版本'
          moreVersions.onclick = () => loadVersions(next)
          versions.append(moreVersions)
        }
      } catch (error) {
        if (signal.aborted) return
        versionNotice.textContent = message(error)
        moreVersions.textContent = '重新读取'
        moreVersions.onclick = () => loadVersions(after)
        versions.append(moreVersions)
      } finally { moreVersions.disabled = false }
    }
    void select(task.id, task.path, task.assetId, task.label + '成品')
    void loadVersions()
  }

  function row(task: Task, version: number) {
    const li = element('li')
    li.dataset.taskId = task.id
    const thumb = element('div', task.status.available ? '核对中' : task.status.poll ? '处理中' : '暂无成品', 'thumb')
    const detail = element('div', '', 'detail')
    const top = element('div', '', 'row')
    const date = element('time', new Date(task.when).toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }))
    date.dateTime = task.when
    top.append(element('h3', task.kind || '任务'), element('span', task.label || '未知', task.live ? 'mode live' : 'mode'), date)
    const status = element('p', task.status.title, 'state ' + task.status.color)
    status.setAttribute('role', 'status')
    detail.append(top, status)
    if (task.status.poll && task.progress > 0) {
      const progress = element('progress')
      progress.setAttribute('aria-label', '生图进度')
      progress.max = 100
      progress.value = task.progress
      detail.append(progress)
    }
    const info = element('details', '', 'meta')
    const summary = task.local ? '本地处理 · 保持原图尺寸'
      : task.label ? 'GPT Image 2.6 · 采用 ' + task.refs.length + ' 项记忆' : '未知处理方式'
    info.append(element('summary', summary),
      element('div', '任务编号 ' + task.id, 'number'))
    for (const ref of task.refs) info.append(element('div', '记忆 ' + ref))
    if (target) info.open = true
    detail.append(info)
    li.append(thumb, detail)
    if (!task.path) return li
    const unavailable = () => {
      status.className = 'state failed'
      status.textContent = '成品暂时不可访问，请刷新核对。'
      thumb.textContent = '无预览'
    }
    async function saveTask(control: HTMLButtonElement) {
      control.disabled = true
      try {
        const url = await download(task.path + '/download', version)
        if (url) save(url, task.assetId)
      } catch (error) {
        if (generation === version) say(message(error), true)
      } finally { control.disabled = false }
    }
    void download(task.path + '/thumbnail', version).then(async url => {
      if (!url) return
      urls.add(url)
      const img = element('img')
      img.alt = '成品缩略图 #' + task.assetId
      img.src = url
      await img.decode()
      if (generation !== version) return
      status.className = 'state available'
      status.textContent = '已归档 · 素材 #' + task.assetId
      thumb.replaceChildren(img)
      const actions = element('div', '', 'row actions')
      const view = element('button', '查看成品与版本', 'primary')
      view.dataset.action = 'preview'
      view.onclick = () => showPreview(task)
      const saveImage = element('button', '下载')
      saveImage.dataset.action = 'download'
      saveImage.onclick = () => saveTask(saveImage)
      actions.append(view, saveImage)
      const review = element('div')
      review.dataset.imageReview = task.id
      detail.append(actions, review)
      if (task.live) metrics?.review(review, task.id, undefined, task.local)
    }).catch(() => { if (generation === version) unavailable() })
    return li
  }

  async function load(automatic = false) {
    const version = ++generation
    window.clearTimeout(timer)
    if (!automatic) rounds = 0
    if (!list.childElementCount) say('正在查询任务…')
    panel.setAttribute('aria-busy', 'true')
    all.disabled = earlier.disabled = refresh.disabled = true
    try {
      const page = target
        ? { items: [await request('image-tasks/' + target)], nextCursor: null }
        : await request('image-tasks' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''))
      if (version !== generation) return
      if (!record(page) || !Array.isArray(page.items) || page.items.length > 100 ||
        page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor.length > 2048)) {
        throw Error(invalid)
      }
      const tasks = page.items.map(read)
      if (target && tasks[0]?.id !== target) throw Error(invalid)
      const expanded = new Set(Array.from(list.querySelectorAll<HTMLElement>('li:has(details[open])'), li => li.dataset.taskId))
      const rows = tasks.map(task => {
        const li = row(task, version)
        if (expanded.has(task.id)) li.querySelector('details')?.setAttribute('open', '')
        return li
      })
      urls.forEach(url => URL.revokeObjectURL(url))
      urls.clear()
      metrics?.clearRows()
      list.replaceChildren(...rows)
      if (automatic && !tasks.some(task => task.status.poll)) void metrics?.usage()
      next = page.nextCursor
      node('imagePage').textContent = target ? '单项任务' : (cursor ? '更早的记录' : '最近的记录') + ' · ' + rows.length + ' 项'
      say(rows.length ? '' : '暂无生图任务。可以回到对话里提出要求。')
      earlier.hidden = !next
      all.hidden = !cursor && !target
      if (tasks.some(task => task.status.poll)) {
        if (++rounds < 90) timer = window.setTimeout(() => {
          if (active && panel.open && version === generation) void load(true)
        }, 4000)
        else say('已暂停自动刷新。点击「刷新」只查询进度，不会重复提交。')
      }
    } catch (error) {
      if (version !== generation) return
      metrics?.clearRows()
      list.replaceChildren()
      say(message(error), true)
      earlier.hidden = true
      all.hidden = !cursor && !target
    } finally {
      if (version === generation) {
        panel.setAttribute('aria-busy', 'false')
        all.disabled = earlier.disabled = refresh.disabled = false
      }
    }
  }
  function show(id = '') {
    if (!active) return
    clearRows()
    if (!id && target && location.hash === '#image-' + target) history.replaceState(null, '', '/portal')
    target = id
    cursor = null
    void loadMode()
    panel.showModal()
    void metrics?.usage()
    node('imageBody').scrollTop = 0
    void load()
  }
  function fromHash() {
    const id = location.hash.slice('#image-'.length)
    if (location.hash.startsWith('#image-') && uuid.test(id)) show(id)
  }
  button('images').onclick = () => show()
  refresh.onclick = () => {
    void metrics?.usage()
    void loadMode()
    void load()
  }
  earlier.onclick = () => {
    if (!next) return
    cursor = next
    clearRows()
    void load()
  }
  all.onclick = () => show()
  button('imageClose').onclick = close
  button('imagePreviewClose').onclick = clearPreview
  panel.oncancel = event => { event.preventDefault(); close() }
  preview.oncancel = event => { event.preventDefault(); clearPreview() }
  window.addEventListener('hashchange', fromHash)
  return {
    showInline,
    start() { active = true; fromHash() },
    openTask(id: string) { if (uuid.test(id)) show(id) },
    reset() { active = false; close() },
  }
}
