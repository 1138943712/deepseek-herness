import { limitNames,type AgentLimits,type TaskGrade } from '../../packages/contracts/agent-limits.ts'

export const limitsMarkup=`<article id="limits">
    <div class="row"><h2>分级步数</h2><button id="limit-read" type="button" disabled>读取步数</button></div>
    <p>每类任务可设 1 至 32 步。实际按分类与执行策略中较小的上限执行，金额与时限另行检查。任务恢复不重置已用步数。</p>
    <div class="grid">`+Object.entries(limitNames).map(([key,label])=>
    `<div><label for="limit-${key}">${label}</label><div class="input"><input id="limit-${key}" type="number" min="1" max="32" step="1" required disabled><span>步</span></div><small id="preview-${key}"></small></div>`).join('')+
    `</div><div class="row"><p id="limit-note" role="status">读取后可修改分级步数。</p>
    <button id="limit-save" type="button" disabled>保存步数</button></div></article>`

export function mountLimits(path:string,request:(path:string,change?:object)=>Promise<unknown>,
  valid:(data:unknown)=>data is AgentLimits,signal:AbortSignal,available:()=>boolean,reload:()=>Promise<void>) {
  const read=document.getElementById('limit-read') as HTMLButtonElement
  const save=document.getElementById('limit-save') as HTMLButtonElement
  const note=document.getElementById('limit-note')!
  const max=document.getElementById('maxSteps') as HTMLInputElement
  const entries=(['chat','lookup','analysis','team','project'] as TaskGrade[]).map(key=>({
    key,input:document.getElementById('limit-'+key) as HTMLInputElement,preview:document.getElementById('preview-'+key)!,
  }))
  let busy=false,current:AgentLimits|undefined
  function values() {
    return {configVersion:current?.configVersion,...Object.fromEntries(entries.map(({key,input})=>[key,input.valueAsNumber]))}
  }
  function update() {
    read.disabled=signal.aborted || busy
    const next=values()
    save.disabled=read.disabled || !current || !valid(next) || entries.every(({key})=>current?.[key]===next[key])
    for(const {key,input,preview} of entries) {
      input.disabled=read.disabled || !current
      const effective=valid(next) && max.validity.valid?Math.min(max.valueAsNumber,next[key]):0
      preview.textContent=effective?'预计最多 '+effective+' 步，预占不超过 '+(effective*0.35).toFixed(2)+' 元':''
    }
  }
  function reset() {
    current=undefined
    for(const {input} of entries) input.value=''
    note.textContent=''
    update()
  }
  async function sync(write:boolean) {
    if(busy || signal.aborted || write && save.disabled) return
    if(!available()) {note.textContent='请先处理执行策略中的修改。';return}
    const next=values()
    busy=true
    update()
    try {
      const result=await request(path,write?next:undefined)
      signal.throwIfAborted()
      if(!valid(result) || write && (result.configVersion!==current!.configVersion+1 ||
          !valid(next) || entries.some(({key})=>next[key]!==result[key]))) throw Error()
      current=result
      for(const {key,input} of entries) input.value=String(result[key])
      note.textContent=(write?'已保存':'已读取')+'分级步数，版本 '+result.configVersion+'。'
      if(write) await reload()
    } catch {
      reset()
      if(!signal.aborted) note.textContent='未确认最新版本，请重新读取分级步数。'
    } finally {busy=false;update()}
  }
  for(const field of [max,...entries.map(e=>e.input)]) field.addEventListener('input',update,{signal})
  signal.addEventListener('abort',reset,{once:true})
  read.onclick=()=>void sync(false)
  save.onclick=()=>void sync(true)
  return update
}
