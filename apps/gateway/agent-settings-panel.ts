import { agentSettingsPath, isAgentSettings, type AgentSettings } from '../../packages/contracts/agent-settings.ts'
import { Reason } from '../../packages/contracts/enums.ts'

/** 只在回环入口核实独立管理员会话后返回。管理页不挂载员工 iframe 或私有缓存。 */
export function adminPanel() {
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 管理 · DeepSeek Harness</title>
<style>
*{box-sizing:border-box}
:root{font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#17223c;background:#f5f7fb;--line:#dce3ee;--blue:#244ed9;--muted:#596982}
body,p,h1,h2{margin:0}
[hidden]{display:none!important}
header,.brand,.row,.input{display:flex;align-items:center}
header{padding:0 16px;background:white;border-bottom:1px solid var(--line);height:52px;gap:16px}
.brand{font-weight:650;gap:8px}
svg{color:var(--blue);width:22px;height:22px;flex:none}
#identity{margin-left:auto;color:var(--muted)}
button,input{font:inherit;color:inherit;border:1px solid var(--line);background:white;border-radius:8px;padding:8px 16px}
button{cursor:pointer}
button:hover:enabled{background:#f1f4fb}
button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:3px solid #718ff9;outline-offset:3px}
#logout{padding:6px 8px;border:0}
main{max-width:720px;margin:52px auto;padding:0 20px}
h1{font-size:26px;line-height:1.3;letter-spacing:-.02em}
h2{font-size:17px;font-weight:600}
p{color:var(--muted)}
h1+p{margin-top:6px}
form{margin-top:24px;background:white;border:1px solid var(--line);border-radius:16px;box-shadow:0 3px 12px #17295005}
section,footer{padding:22px 26px}
section+section,footer{border-top:1px solid var(--line)}
.row{justify-content:space-between;gap:12px;flex-wrap:wrap}
#current{color:var(--blue);font-weight:600}
label{display:block;font-weight:550;margin-bottom:8px}
.input{gap:10px}
input{width:130px;font-size:16px;font-variant-numeric:tabular-nums}
#hint{margin-top:14px;font-size:13px}
#feedback{max-width:100%;overflow-wrap:anywhere}
#feedback[data-mode=error]{color:#ac2631}
#feedback[data-mode=ok]{color:#14654c}
#save{background:var(--blue);color:white;border-color:transparent;font-weight:600}
#save:enabled:hover{background:#183fbe}
.buttons{gap:8px;margin-left:auto}
@media(max-width:540px){header{gap:10px;padding:0 10px}main{margin:26px auto;padding:0 14px}
section,footer{padding:18px}h1{font-size:23px}.buttons{width:100%;justify-content:flex-end}}
</style></head>
<body>
<header>
  <div class="brand"><svg aria-hidden="true" viewBox="0 0 28 28" fill="currentColor"><path d="M2 8 14 1l12 7-12 7zM2 12l12 7 12-7v5l-12 7-12-7z"/></svg>管理工作区</div>
  <span id="identity">admin</span><button type="button" id="logout">退出</button>
</header>
<main>
  <h1>Agent 管理</h1>
  <p>管理所有员工工作区的任务恢复策略。</p>
  <form id="settings" method="post">
    <section class="row"><h2>断点自动恢复</h2><span id="current"></span></section>
    <section>
      <label for="recoveryHours">恢复有效期</label>
      <div class="input">
        <input id="recoveryHours" type="number" inputmode="numeric" aria-describedby="hint" min="1" max="168" step="1" required disabled>
        <span>小时</span>
      </div>
      <p id="hint">可填写 1 至 168 的整数，默认 24 小时。修改后仅影响此后首次中断的任务，已中断任务的截止时间保持不变。</p>
    </section>
    <footer class="row">
      <p id="feedback" role="status" aria-live="polite">正在加载设置…</p>
      <div class="row buttons">
        <button id="reload" type="button" disabled>重新读取</button>
        <button id="save" type="submit" disabled>保存设置</button>
      </div>
    </footer>
  </form>
</main>
<script>(${mountAdmin.toString()})(${JSON.stringify(agentSettingsPath)},${isAgentSettings.toString()},${Reason.StaleVersion})</script>
</body></html>`
}

function mountAdmin(path:string, valid:typeof isAgentSettings, stale:number) {
  function get<T extends HTMLElement>(id:string, type:new()=>T) {
    const el = document.getElementById(id)
    if (!(el instanceof type)) throw Error('管理页面加载异常')
    return el
  }
  const logout=get('logout',HTMLButtonElement)
  const reload=get('reload',HTMLButtonElement)
  const form=get('settings',HTMLFormElement)
  const hours=get('recoveryHours',HTMLInputElement)
  const save=get('save',HTMLButtonElement)
  const current=get('current',HTMLElement)
  const feedback=get('feedback',HTMLElement)
  const session = new AbortController()
  const channel = new BroadcastChannel('dsh-portal')
  let csrf=''
  let saved:AgentSettings|undefined
  let busy=false
  let checking=false
  function record(value:unknown):value is Record<string,unknown> {
    return !!value && typeof value==='object' && !Array.isArray(value)
  }
  function note(text:string,mode='') {
    feedback.dataset.mode=mode
    feedback.textContent=text
  }
  function update() {
    const blocked=busy || session.signal.aborted
    hours.disabled=blocked || !saved
    reload.disabled=blocked || !csrf
    save.disabled=hours.disabled || !hours.validity.valid || hours.valueAsNumber===saved?.recoveryHours
  }
  function clear() {
    session.abort()
    csrf=''
    saved=undefined
    hours.value=''
    current.textContent=''
    update()
  }
  function leave() {
    if (session.signal.aborted) return
    clear()
    location.replace('/portal')
  }
  async function request(url:string,change?:AgentSettings,closing=false) {
    const headers=new Headers()
    if (csrf) headers.set('X-CSRF-Token',csrf)
    if (change) headers.set('Content-Type','application/json')
    const signal=AbortSignal.any([session.signal,AbortSignal.timeout(12_000)])
    const response=await fetch(url,{method:closing?'POST':change?'PATCH':'GET',headers,signal,
      body:change?JSON.stringify(change):undefined,credentials:'same-origin',redirect:'error',cache:'no-store'})
    const result:unknown=await response.json()
    signal.throwIfAborted()
    if (!record(result) || Object.keys(result).length!==3 || !('data' in result) ||
      typeof result.message!=='string' || !result.message.trim() || typeof result.code!=='number') throw Error()
    if (!response.ok || result.code!==200) {
      if (response.status===401 || response.status===403) leave()
      throw Object.assign(new Error('请求失败'),{code:result.code})
    }
    return result.data
  }
  function display(value:unknown,keepDraft=false) {
    if (!valid(value)) throw Error()
    saved=value
    current.textContent='当前生效 '+value.recoveryHours+' 小时'
    if (!keepDraft) hours.value=String(value.recoveryHours)
  }
  async function change(write:boolean) {
    if (busy || !csrf || session.signal.aborted) return
    const draft=write ? {recoveryHours:hours.valueAsNumber,configVersion:saved?.configVersion} : undefined
    if (write && !valid(draft)) return
    busy=true
    update()
    note(write?'正在保存…':'正在加载设置…')
    let conflict=false
    try {
      try {
        display(await request(path,valid(draft)?draft:undefined))
      } catch (error) {
        if (!write || !record(error) || error.code!==stale) throw error
        conflict=true
        display(await request(path),true)
      }
      if (conflict) note('其他会话已修改，输入已保留，请核对。','error')
      else if (write) note('已保存，两个工作区均已生效。','ok')
      else note('')
    } catch {
      if (!session.signal.aborted) {
        saved=undefined
        current.textContent=''
        note(write?'未能确认结果，请重新读取。':'暂时无法读取设置，请重试。','error')
      }
    } finally {busy=false;update()}
  }
  async function sync() {
    if (checking || session.signal.aborted) return
    checking=true
    try {
      const data=await request('/api/v1/session')
      if (!record(data) || data.username!=='admin' || data.canManageAgent!==true ||
          typeof data.csrf!=='string' || !data.csrf || csrf && csrf!==data.csrf) return leave()
      if (!csrf) {
        csrf=data.csrf
        await change(false)
      }
    } catch {
      if (!session.signal.aborted) {
        clear()
        note('无法核实管理权限，请刷新页面。','error')
      }
    } finally {checking=false}
  }
  hours.oninput=update
  reload.onclick=()=>void change(false)
  form.onsubmit=event=>{event.preventDefault();if(!save.disabled)void change(true)}
  logout.onclick=async()=>{
    if (!csrf) return location.replace('/portal')
    logout.disabled=true
    try {
      await request('/api/v1/logout',undefined,true)
      channel.postMessage('logout')
      leave()
    } catch {
      if (!session.signal.aborted) {
        clear()
        note('未确认退出，请刷新核对。','error')
        logout.disabled=false
      }
    }
  }
  channel.onmessage=event=>{if(event.data==='login'||event.data==='logout')leave()}
  window.addEventListener('pagehide',clear)
  window.addEventListener('pageshow',event=>{if(event.persisted)location.replace('/portal')})
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void sync()})
  window.setInterval(()=>void sync(),15000)
  void sync()
}
