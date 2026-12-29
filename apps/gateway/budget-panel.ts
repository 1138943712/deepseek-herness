import type { AgentBudget } from '../../packages/contracts/agent-budget.ts'

export const budgetMarkup=`<article id="agent-budget">
    <div class="row"><h2>文字任务预算</h2><button id="budget-read" type="button" disabled>读取预算</button></div>
    <p>金额单位为人民币元。留空不限，零会阻止新请求。每次预占 0.35 元，结算后按实付或高峰价估算，未知和未结算的失败保留预占。仅适用于登记的文字 Agent 请求。</p>
    <div class="grid">
      <div><label for="task-cny">单任务上限</label><div class="input"><input id="task-cny" type="text" maxlength="11" inputmode="decimal" disabled><span>元</span></div></div>
      <div><label for="day-cny">每人每日上限</label><div class="input"><input id="day-cny" type="text" maxlength="11" inputmode="decimal" disabled><span>元</span></div><small>按上海时间零点重置</small></div>
      <div><label for="parallel-limit">单批并发上限</label><div class="input"><input id="parallel-limit" type="number" min="1" max="5" step="1" disabled><span>路</span></div><small>1 至 5，整批先预占再执行</small></div>
    </div>
    <p id="budget-estimate"></p>
    <div class="row"><p id="budget-note" role="status">读取后可调整预算。</p>
      <button id="budget-save" type="button" disabled>保存预算</button></div>
  </article>`

export function mountBudget(path:string,request:(path:string,change?:object)=>Promise<unknown>,
  valid:(data:unknown)=>data is AgentBudget,signal:AbortSignal,allowChange:()=>boolean,onSaved:()=>Promise<void>) {
  const input=(id:string)=>document.getElementById(id) as HTMLInputElement
  const task=input('task-cny'),day=input('day-cny'),width=input('parallel-limit'),steps=input('maxSteps')
  const note=document.getElementById('budget-note')!,estimate=document.getElementById('budget-estimate')!
  const read=document.getElementById('budget-read') as HTMLButtonElement
  const save=document.getElementById('budget-save') as HTMLButtonElement
  let current:AgentBudget|undefined
  let busy=false
  function values() {
    return {configVersion:current?.configVersion,taskCny:task.value||null,dayCny:day.value||null,
      parallelLimit:width.valueAsNumber}
  }
  function update() {
    read.disabled=busy || signal.aborted
    for(const field of [task,day,width]) field.disabled=read.disabled || !current
    const next=values()
    save.disabled=task.disabled || !valid(next) || !!current && current.taskCny===next.taskCny &&
      current.dayCny===next.dayCny && current.parallelLimit===next.parallelLimit
    const limit=Math.min(...[next.dayCny,next.taskCny].map(v=>v===null?Infinity:Number(v)))
    const count=steps.valueAsNumber
    estimate.textContent=!current?'':!valid(next)?'金额最多 6 位整数和 4 位小数，并发只允许 1 至 5 的整数。':
      limit<0.35?'预算不足一次预占，将阻止新增请求。':
      Number.isInteger(count) && count>0 && count<=32?'按页面的 '+count+' 步计算，最多预占 '+(count*0.35).toFixed(2)+
        ' 元。'+(Math.round(limit*10000)<count*3500?'预算较低，整批预占可能被拒绝。':''):''
  }
  function clear() {
    current=undefined
    task.value=day.value=width.value=''
    note.textContent=''
    update()
  }
  async function sync(write:boolean) {
    if(busy || signal.aborted) return
    if(!allowChange()) {note.textContent='请先处理执行策略中的修改。';return}
    const change=values()
    if(write && (save.disabled || !valid(change))) return
    busy=true
    note.textContent=write?'正在保存…':'正在读取…'
    update()
    try {
      const value=await request(path,write?change:undefined)
      signal.throwIfAborted()
      if(!valid(value) || write && value.configVersion!==current!.configVersion+1) throw Error()
      current=value
      task.value=value.taskCny??''
      day.value=value.dayCny??''
      width.value=String(value.parallelLimit)
      note.textContent=(write?'已保存':'已读取')+'预算，配置版本 '+value.configVersion+'。'
      if(write) await onSaved()
    } catch {
      clear()
      if(!signal.aborted) note.textContent='未能确认当前版本，请重新读取预算。'
    } finally {busy=false;update()}
  }
  for(const field of [task,day,width,steps]) field.addEventListener('input',update,{signal})
  read.onclick=()=>void sync(false)
  save.onclick=()=>void sync(true)
  signal.addEventListener('abort',clear,{once:true})
  return update
}
