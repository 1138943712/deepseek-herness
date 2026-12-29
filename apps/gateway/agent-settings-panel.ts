import { limitsMarkup, mountLimits } from './limits-panel.ts'
import { limitsPath, isAgentLimits } from '../../packages/contracts/agent-limits.ts'
import { budgetMarkup, mountBudget } from './budget-panel.ts'
import { budgetPath, isAgentBudget } from '../../packages/contracts/agent-budget.ts'
import { connectorMarkup, mountConnectors } from './connector-panel.ts'
import { connectorsPath, isConnectorList } from '../../packages/contracts/connectors.ts'
import { toolCatalog } from './tool-center.ts'
import {
  agentCostsPath, agentPriceLabels, agentRoleLabels, agentOverviewPath, agentPolicyPath, agentStepCodes, agentStepLabels, agentToolCodes, agentToolLabels,
  agentDeliveriesPath, deliveryOutcomeCodes, deliveryOutcomeLabels, deliveryReasonLabels,
  isAgentCosts, isAgentDeliveries, isAgentOverview, isAgentPolicy, type AgentPolicy,
} from '../../packages/contracts/agent-settings.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { qualityBoard } from './agent-quality-board.ts'
import { dashboardElements, renderDashboard, renderCosts, renderDeliveries } from './agent-settings-dashboard.ts'

type NumericField=Exclude<keyof AgentPolicy,'configVersion'|'tools'|'memoryEnabled'>
const params={
  limits:limitsPath,budget:budgetPath,connectors:connectorsPath,costs:agentCostsPath,roles:agentRoleLabels,prices:agentPriceLabels,
  deliveries:agentDeliveriesPath,outcomes:deliveryOutcomeCodes,outcomeLabels:deliveryOutcomeLabels,reasons:deliveryReasonLabels,
  path:agentPolicyPath,overview:agentOverviewPath,stale:Reason.StaleVersion,
  steps:agentStepCodes,labels:agentStepLabels,codes:agentToolCodes,tools:agentToolLabels,
}
function field(id:NumericField,label:string,min:number,max:number,unit='次') {
  return `<div><label for="${id}">${label}</label>
    <div class="input"><input id="${id}" type="number" inputmode="numeric" min="${min}" max="${max}"
      aria-describedby="${id}-range" step="1" required disabled><span>${unit}</span></div>
    <small id="${id}-range">${min} 至 ${max}，仅限整数</small></div>`
}

/** 只在回环入口核实独立管理员会话后返回。管理页不挂载员工 iframe 或私有缓存。 */
export function adminPanel() {
  const toggles=Object.entries(agentToolCodes).map(([name,code])=>
    `<label class="toggle"><input type="checkbox" id="${name}" disabled>${agentToolLabels[code]}</label>`).join('')
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 管理 · DeepSeek Harness</title>
<style>
*{box-sizing:border-box}
:root{font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#17223c;background:#f5f7fb;
  --line:#dce3ee;--blue:#244ed9;--muted:#596982;font-variant-numeric:tabular-nums;scroll-padding:24px}
body,p,h1,h2,h3{margin:0}
header,.brand,.row,.input,nav,.toggle{display:flex;align-items:center}
header{padding:0 16px;background:white;border-bottom:1px solid var(--line);height:52px;gap:16px}
.brand{font-weight:650;gap:8px}
svg{color:var(--blue);width:22px;height:22px;flex:none}
#identity{margin-left:auto;color:var(--muted)}
button,input,select{font:inherit;color:inherit;border:1px solid #c6d1e1;background:white;border-radius:8px;padding:8px 14px}
button,select,.toggle{cursor:pointer}
button:hover:enabled,select:hover,.toggle:hover{background:#f1f4fb}
button:disabled,input:disabled{opacity:.55;cursor:default}
:focus-visible{outline:3px solid #718ff9;outline-offset:3px}
#logout{padding:6px 8px;border:0}
main{max-width:1080px;margin:32px auto;padding:0 20px}
h1{font-size:26px;line-height:1.3;letter-spacing:-.02em}
h2{font-size:18px}
h3{font-size:16px}
p,small,#version{color:var(--muted);overflow-wrap:anywhere}
p,small{font-size:13px}
small{display:block;margin-top:4px}
nav,.row,.input{gap:12px}
nav{flex-wrap:wrap}
a,#current{color:var(--blue);font-weight:550}
a{text-underline-offset:5px}
a:not(:hover){text-decoration:none}
article,form{margin-top:18px;background:white;border:1px solid var(--line);border-radius:14px;box-shadow:0 3px 12px #17295005}
section,article,footer{padding:20px 24px}
section+section,footer{border-top:1px solid var(--line)}
.row{justify-content:space-between;flex-wrap:wrap}
.detail{margin-top:18px}
.metrics,.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:16px;margin:16px 0}
.metrics{padding:16px;background:#f4f7fc;border-radius:10px}
.metrics strong{font-size:21px;display:block;overflow-wrap:anywhere}
label{display:block;font-weight:550;margin-bottom:6px}
.toggle{gap:10px;margin:0;padding:8px;border-radius:8px;background:#f7f9fc}
#agent-budget input[type=text]{width:150px;min-width:0;max-width:100%;font-size:16px}
input[type=number]{width:125px;font-size:16px}
input[type=checkbox]{margin:0;accent-color:var(--blue);width:18px;height:18px}
.scroll{overflow:auto;margin:12px 0}
table{border-collapse:collapse;width:100%;font-size:13px;white-space:nowrap}
caption{text-align:left;font-weight:600;font-size:14px;padding-bottom:6px}
th,td{text-align:right;padding:7px;border-bottom:1px solid var(--line)}
th{font-weight:500;color:var(--muted);background:#f5f7fb}
td:first-child,th:first-child{text-align:left}
:is(#cost-dashboard,#delivery-dashboard) .metrics strong{font-size:17px}
:is(#cost-dashboard,#delivery-dashboard) :is(th,td):first-child{position:sticky;left:0;background:white;box-shadow:1px 0 var(--line)}
#cost-dashboard button+button{margin-left:6px}
#cost-dashboard button[aria-pressed=true]{color:var(--blue);border-color:var(--blue);background:#f1f4ff}
#quality button{border:0;padding:2px 5px;background:transparent;color:var(--blue);font-weight:550}
#quality button:hover,#quality button[aria-pressed=true]{background:#e3ecff}
#quality :is(th,td):first-child{position:sticky;left:0;z-index:1;background:white;box-shadow:1px 0 var(--line)}
#quality tr:last-child td{font-weight:600;background:#f4f7fc}
#quality meter{width:56px;height:12px;margin-left:8px;vertical-align:middle}
#quality meter::-webkit-meter-optimum-value{background:var(--blue)}
#quality summary{color:var(--blue);font-size:13px;cursor:pointer;width:fit-content;margin:6px 0}
#quality-cost{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:14px;margin-bottom:12px}
#quality-cost strong{font-size:17px;overflow-wrap:anywhere}
footer{position:sticky;bottom:0;background:white;box-shadow:0 -4px 12px #17295008;border-radius:0 0 14px 14px}
#feedback{flex:1}
#feedback[data-mode=error],#validation{color:#ac2631}
#feedback[data-mode=ok]{color:#14654c}
#save{background:var(--blue);color:white;border-color:transparent;font-weight:600}
#save:enabled:hover{background:#183fbe}
.buttons{gap:8px;margin-left:auto}
@media(max-width:540px){
  header{gap:10px;padding:0 10px}main{margin:24px auto;padding:0 12px}
  section,article,footer{padding:16px}h1{font-size:23px}.buttons{width:100%;justify-content:flex-end}
  .metrics{grid-template-columns:1fr 1fr;padding:12px}.metrics strong{font-size:17px}
  .grid{grid-template-columns:repeat(auto-fit,minmax(136px,1fr));gap:12px}
  #agent-budget .grid{grid-template-columns:1fr}
  .input{gap:5px}input[type=number]{width:96px;padding:7px 8px}nav{gap:10px}
  .toggle{font-size:13px;padding:7px;gap:6px}
}
</style></head>
<body>
<header>
  <div class="brand"><svg aria-hidden="true" viewBox="0 0 28 28" fill="currentColor"><path d="M2 8 14 1l12 7-12 7zM2 12l12 7 12-7v5l-12 7-12-7z"/></svg>管理工作区</div>
  <span id="identity">admin</span><button type="button" id="logout">退出</button>
</header>
<main>
  <div class="row"><h1>Agent 管理</h1>
    <nav aria-label="管理栏目"><a href="#overview">运行概览</a><a href="#deliveries">交付分析</a><a href="#costs">调用费用</a><a href="#agent-budget">预算</a><a href="#limits">步数</a><a href="#execution">执行策略</a><a href="#tools">工具与记忆</a><a href="#connectors">外接工具</a><a href="#recovery">断点恢复</a></nav>
  </div>
  <article id="overview">
    <div class="row"><div><h2>运行概览</h2><p>最近七天 · 上海时间 · 全部工作区汇总</p></div>
      <button id="refresh" type="button" disabled>刷新统计</button></div>
    <p id="loading" role="status">正在加载统计…</p>
    <div id="dashboard"></div>
  </article>
  <article id="deliveries">
    <div class="row"><div><h2>交付分析</h2><p>近 24 小时 · 文字协作 · 全部工作区 · 人民币元（CNY）</p></div>
      <button id="delivery-refresh" type="button" disabled>刷新交付</button></div>
    <p id="delivery-loading" role="status">正在加载交付数据…</p>
    <div id="delivery-dashboard"></div>
  </article>
  <article id="costs">
    <div class="row"><div><h2>调用费用</h2><p>近 24 小时 · deepseek-flash · 全部工作区 · 人民币元（CNY）</p></div>
      <button id="cost-refresh" type="button" disabled>刷新费用</button></div>
    <p id="cost-loading" role="status">正在加载费用…</p>
    <div id="cost-dashboard"></div>
  </article>
  ${budgetMarkup}
  ${limitsMarkup}
  ${connectorMarkup}
  <form id="settings" method="post">
    <section id="execution">
      <div class="row"><h2>执行策略</h2><span id="version"></span></div>
      <p>对话模型固定为 deepseek-flash。单次超时不能超过整轮预算。本地复算与修正不消耗模型请求。</p>
      <div class="grid">
        ${field('maxSteps','最大模型步数',1,32,'步')}
        ${field('budgetMs','整轮时间预算',5000,180000,'毫秒')}
        ${field('requestTimeoutMs','单次请求超时',1000,90000,'毫秒')}
        ${field('maxTokens','单次最大输出',256,8192,'Token')}
        ${field('maxCorrections','模型纠错请求上限',0,1)}
        ${field('maxReplans','重新规划上限',0,2)}
        ${field('readRetries','只读工具重试上限',0,2)}
      </div>
      <p id="validation" role="alert"></p>
    </section>
    <section id="tools">
      <h2>工具与个人记忆</h2>
      <details><summary>工具中心 · 权限、参数与超时</summary>
        <p>目录内的工具只读，工具本身免费，模型调用单独计量。仅本轮数据工具可通过工作区 MCP 使用，开关与对话共用。</p>
        <div style="overflow:auto"><table><thead><tr><th>工具</th><th>范围</th><th>对话参数</th><th>超时</th><th>MCP</th></tr></thead>
        <tbody>${toolCatalog.map(t=>`<tr><td>${t.label}</td><td>${t.scope}</td><td>${t.args}</td><td>${t.timeoutMs/1000} 秒</td><td>${t.mcp?'支持':'—'}</td></tr>`).join('')}</tbody></table></div>
      </details>
      <p>勾选允许使用的工具。员工仍仅可读取本人数据，图片工具只查询已有任务。</p>
      <div class="grid">${toggles}</div>
      <label class="toggle"><input id="memoryEnabled" type="checkbox" disabled>允许 Agent 按需检索个人记忆</label>
      <p>关闭后，个人偏好工具的勾选会保留，重新开启检索后按勾选生效。不会删除已有记忆。</p>
    </section>
    <section id="recovery">
      <div class="row"><h2>断点自动恢复</h2><span id="current"></span></div>
      <div class="grid">${field('recoveryHours','恢复有效期',1,168,'小时')}</div>
      <p>默认 24 小时。已中断任务的截止时间保持不变。恢复前将重新核对权限和执行策略。</p>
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
<script>(${mountAdmin.toString()})(${JSON.stringify(params)},${isAgentPolicy.toString()},${isAgentOverview.toString()},
  (${qualityBoard.toString()})(),${renderDashboard.toString()},${isAgentCosts.toString()},${renderCosts.toString()},${dashboardElements.toString()},
  ${isAgentDeliveries.toString()},${renderDeliveries.toString()},${mountConnectors.toString()},${isConnectorList.toString()},${mountBudget.toString()},${isAgentBudget.toString()},${mountLimits.toString()},${isAgentLimits.toString()})</script>
</body></html>`
}

function mountAdmin(
  config:typeof params,valid:typeof isAgentPolicy,validOverview:typeof isAgentOverview,
  quality:ReturnType<typeof qualityBoard>,render:typeof renderDashboard,
  validCosts:typeof isAgentCosts,renderFees:typeof renderCosts,create:typeof dashboardElements,
  validDeliveries:typeof isAgentDeliveries,renderResults:typeof renderDeliveries,
  mount:typeof mountConnectors,validList:typeof isConnectorList,
  budgetMount:typeof mountBudget,budgetCheck:typeof isAgentBudget,
  limitMount:typeof mountLimits,limitCheck:typeof isAgentLimits,
) {
  function get<T extends HTMLElement>(id:string, type:new()=>T) {
    const el = document.getElementById(id)
    if (!(el instanceof type)) throw Error('管理页面加载异常')
    return el
  }
  const logout=get('logout',HTMLButtonElement)
  const reload=get('reload',HTMLButtonElement)
  const form=get('settings',HTMLFormElement)
  const save=get('save',HTMLButtonElement)
  const current=get('current',HTMLElement)
  const feedback=get('feedback',HTMLElement)
  const version=get('version',HTMLElement)
  const validation=get('validation',HTMLElement)
  const refresh=get('refresh',HTMLButtonElement)
  const dashboard=get('dashboard',HTMLElement)
  const loading=get('loading',HTMLElement)
  const memory=get('memoryEnabled',HTMLInputElement)
  const numbers:NumericField[]=['maxSteps','budgetMs','requestTimeoutMs','maxTokens','maxCorrections','maxReplans','readRetries','recoveryHours']
  const tools=Object.keys(config.codes)
  const input=(name:string)=>get(name,HTMLInputElement)
  const session = new AbortController()
  const costs=summary('cost',config.costs,'费用','近 24 小时暂无模型调用。',(root,data)=>{
    if (!validCosts(data)) throw Error()
    if (data.groups.length) renderFees(root,data,config.roles,config.prices,create)
    return data.groups.length
  })
  const deliveries=summary('delivery',config.deliveries,'交付数据','近 24 小时暂无文字协作。',(root,data)=>{
    if (!validDeliveries(data,config.outcomes)) throw Error()
    if (data.groups.length) renderResults(root,data,config.outcomes,config.outcomeLabels,config.reasons,create,quality)
    return data.groups.length
  })
  const channel = new BroadcastChannel('dsh-portal')
  let csrf=''
  let saved:AgentPolicy|undefined
  let busy=false
  let checking=false
  function record(value:unknown):value is Record<string,unknown> {
    return !!value && typeof value==='object' && !Array.isArray(value)
  }
  function note(text:string,mode='') {
    feedback.dataset.mode=mode
    feedback.textContent=text
  }
  function edits() {
    if (!saved) return
    const next={...saved,memoryEnabled:memory.checked,tools:{...saved.tools}}
    for (const id of numbers) next[id]=input(id).valueAsNumber
    for (const name of tools) next.tools[name]=input(name).checked
    if (memory.checked!==saved.memoryEnabled || tools.some(name=>next.tools[name]!==saved?.tools[name]) ||
      numbers.some(id=>next[id]!==saved?.[id])) return next
  }
  function update() {
    const blocked=busy || session.signal.aborted
    for (const el of form.querySelectorAll('input')) el.disabled=blocked || !saved
    if (!memory.checked) {
      input('list_personal_preferences').disabled=true
      input('get_preference').disabled=true
    }
    reload.disabled=blocked || !csrf
    const draft=edits()
    validation.textContent=draft && draft.requestTimeoutMs>draft.budgetMs?'请将单次请求超时设为不超过整轮预算的值。':''
    save.disabled=blocked || !valid(draft,config.codes)
  }
  function clear() {
    session.abort()
    csrf=''
    saved=undefined
    form.reset()
    current.textContent=''
    version.textContent=''
    feedback.textContent=''
    dashboard.replaceChildren()
    refresh.disabled=true
    loading.textContent=''
    update()
  }
  function leave() {
    if (session.signal.aborted) return
    clear()
    location.replace('/portal')
  }
  async function request(url:string,change?:object,closing=false) {
    const headers=new Headers()
    if (csrf) headers.set('X-CSRF-Token',csrf)
    if (change) headers.set('Content-Type','application/json')
    const signal=AbortSignal.any([session.signal,AbortSignal.timeout(12_000)])
    const response=await fetch(url,{method:closing?'POST':change?'PATCH':'GET',headers,signal,
      body:change?JSON.stringify(change):undefined,credentials:'same-origin',redirect:'error',cache:'no-store'})
    if (response.status===401 || response.status===403) {
      leave()
      throw Error()
    }
    const result:unknown=await response.json()
    signal.throwIfAborted()
    if (!record(result) || Object.keys(result).length!==3 || !('data' in result) ||
      typeof result.message!=='string' || !result.message.trim() || typeof result.code!=='number') throw Error()
    if (!response.ok || result.code!==200) {
      throw Object.assign(new Error('请求失败'),{code:result.code})
    }
    return result.data
  }
  async function overview() {
    if (!csrf || session.signal.aborted) return
    refresh.disabled=true
    loading.textContent='正在加载统计…'
    try {
      const data=await request(config.overview)
      if (!validOverview(data)) throw Error()
      render(dashboard,data,config.steps,config.labels,config.tools,create,quality)
      loading.textContent=''
    } catch {
      if (!session.signal.aborted) {
        dashboard.replaceChildren()
        loading.textContent='统计暂不可用，请稍后刷新。'
      }
    } finally {refresh.disabled=session.signal.aborted}
  }
  function summary(id:string,url:string,label:string,empty:string,show:(root:HTMLElement,data:unknown)=>number) {
    const button=get(id+'-refresh',HTMLButtonElement)
    const root=get(id+'-dashboard',HTMLElement)
    const status=get(id+'-loading',HTMLElement)
    function reset() {
      root.replaceChildren()
      button.disabled=true
      status.textContent=''
    }
    session.signal.addEventListener('abort',reset,{once:true})
    async function load() {
      if (!csrf || session.signal.aborted) return
      button.disabled=true
      status.textContent='正在加载'+label+'…'
      try {
        const data=await request(url)
        if (session.signal.aborted) return
        root.replaceChildren()
        status.textContent=show(root,data)?'':empty
      } catch {
        if (!session.signal.aborted) {
          reset()
          status.textContent=label+'暂不可用，请稍后刷新。'
        }
      } finally {button.disabled=session.signal.aborted}
    }
    button.onclick=()=>void load()
    return load
  }
  function display(value:unknown,keepDraft=false) {
    if (!valid(value,config.codes)) throw Error()
    // 版本冲突时只保留本页确实改动的字段，避免覆盖其他会话刚调整的工具或预算。
    const prior=keepDraft?saved:undefined
    for (const id of numbers) {
      const el=input(id)
      if (!prior || prior[id]===el.valueAsNumber) el.value=String(value[id])
    }
    for (const name of tools) {
      const el=input(name)
      if (!prior || prior.tools[name]===el.checked) el.checked=value.tools[name]
    }
    if (!prior || prior.memoryEnabled===memory.checked) memory.checked=value.memoryEnabled
    saved=value
    current.textContent='当前生效 '+value.recoveryHours+' 小时'
    version.textContent='当前配置版本 '+value.configVersion
  }
  async function change(write:boolean) {
    if (busy || !csrf || session.signal.aborted) return
    const draft=write ? edits() : undefined
    if (write && !valid(draft,config.codes)) return
    busy=true
    update()
    note(write?'正在保存…':'正在加载设置…')
    let conflict=false
    try {
      try {
        display(await request(config.path,draft))
      } catch (error) {
        if (!write || !record(error) || error.code!==config.stale) throw error
        conflict=true
        display(await request(config.path),true)
      }
      if (conflict) note('其他会话已修改，输入已保留，未编辑的项目已刷新，请核对。','error')
      else if (write) note('已保存，两个工作区的新任务均按此配置执行。','ok')
      else note('设置适用于全部员工工作区。')
    } catch {
      if (!session.signal.aborted) {
        saved=undefined
        current.textContent=''
        version.textContent=''
        note(write?'未能确认结果，请重新读取。':'暂时无法读取设置，请重试。','error')
      }
    } finally {busy=false;update()}
  }
  const limits=limitMount(config.limits,request,limitCheck,session.signal,()=>!busy && !edits(),async()=>{
    if(!busy && !edits()) await change(false)
  })
  const budget=budgetMount(config.budget,request,budgetCheck,session.signal,()=>!busy && !edits(),async()=>{
    if(!busy && !edits()) await change(false)
  })
  const connectors=mount(config.connectors,request,validList,session.signal,()=>!busy && !edits(),async()=>{
    if(!busy && !edits()) await change(false)
  })
  async function sync() {
    if (checking || session.signal.aborted) return
    checking=true
    try {
      const data=await request('/api/v1/session')
      if (!record(data) || data.username!=='admin' || data.canManageAgent!==true ||
          typeof data.csrf!=='string' || !data.csrf || csrf && csrf!==data.csrf) return leave()
      if (!csrf) {
        csrf=data.csrf
        connectors()
        budget()
        limits()
        await Promise.all([change(false),overview(),costs(),deliveries()])
      }
    } catch {
      if (!session.signal.aborted) {
        clear()
        note('无法核实管理权限，请刷新页面。','error')
      }
    } finally {checking=false}
  }
  form.oninput=()=>{update();if(saved && !busy)note(edits()?'有未保存的修改。':'设置适用于全部员工工作区。')}
  refresh.onclick=()=>void overview()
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
