import type { ConnectorList } from '../../packages/contracts/connectors.ts'

export const connectorMarkup=`<article id="connectors">
    <div class="row"><h2>外接只读工具</h2><button id="discover-connectors" type="button" disabled>发现工具</button></div>
    <p>只显示运维已部署的清单。发现工具仅检查本机配置，外部 MCP 服务在员工发起查询时校验。启用不会增加工作区权限。</p>
    <div id="connector-grid" class="grid"></div>
    <div class="row"><p id="connector-status" role="status">尚未读取清单。</p>
      <button id="connector-save" type="button" disabled>保存工具授权</button></div>
  </article>`

export function mountConnectors(path:string,request:(path:string,change?:object)=>Promise<unknown>,
  valid:(data:unknown)=>data is ConnectorList,signal:AbortSignal,allowChange:()=>boolean,onSaved:()=>Promise<void>) {
  const discover=document.getElementById('discover-connectors')
  const commit=document.getElementById('connector-save')
  const grid=document.getElementById('connector-grid')
  const status=document.getElementById('connector-status')
  if(!(discover instanceof HTMLButtonElement) || !(commit instanceof HTMLButtonElement) || !grid || !status)
    throw Error('未能加载外接工具')
  const reload=discover,save=commit,items=grid,note=status
  let list:ConnectorList|undefined
  let busy=false
  const choices=new Map<string,HTMLInputElement>()
  const enabled=()=>[...choices].filter(([,input])=>input.checked).map(([name])=>name)
  function reset() {
    list=undefined
    choices.clear()
    items.replaceChildren()
    reload.disabled=true
    save.disabled=true
    note.textContent=''
  }
  signal.addEventListener('abort',reset,{once:true})
  function update() {
    const disabled=busy || signal.aborted
    reload.disabled=disabled
    save.disabled=disabled || !list || ![...choices].some(([key,input])=>input.checked!==list?.enabled.includes(key))
    for(const input of choices.values()) input.disabled=disabled
  }
  function display(data:ConnectorList) {
    reset()
    list=data
    for(const item of data.items) {
      const box=document.createElement('div'),title=document.createElement('label'),input=document.createElement('input')
      const detail=document.createElement('small'),example=document.createElement('small')
      title.className='toggle'
      input.type='checkbox'
      input.checked=data.enabled.includes(item.id)
      input.onchange=update
      title.append(input,item.label)
      detail.textContent=(item.typeCode===10?'HTTP':'MCP')+' · '+item.slots.map(s=>s===10?'工作区 A':'工作区 B').join('、')+
        ' · '+item.timeoutMs/1000+' 秒 · '+item.columns.join('、')
      example.textContent='查询外部指标：'+item.label
      box.append(title,detail,example)
      items.append(box)
      choices.set(item.id,input)
    }
  }
  async function load(write:boolean) {
    if(busy || signal.aborted || write && (!list || save.disabled)) return
    if(write && !allowChange()) {
      note.textContent='请先保存或重新读取执行策略。'
      return
    }
    busy=true
    update()
    note.textContent=write?'正在保存工具授权…':'正在检查本机清单…'
    try {
      const change=write && list?{configVersion:list.configVersion,manifestHash:list.manifestHash,enabled:enabled()}:undefined
      const data=await request(path,change)
      if(signal.aborted) return
      if(!valid(data)) throw Error()
      display(data)
      note.textContent=write?'已保存。新任务按最新授权执行。':data.items.length?
        '已发现 '+data.items.length+' 项，当前启用 '+data.enabled.length+' 项。':'尚未部署外接工具。默认不向外部服务发出请求。'
      if(write) await onSaved()
    } catch {
      reset()
      if(!signal.aborted) note.textContent=write?'未确认保存结果，请重新发现工具。':'读取失败，请检查部署清单后再试。'
    } finally {busy=false;update()}
  }
  reload.onclick=()=>void load(false)
  save.onclick=()=>void load(true)
  return update
}
