import { agentRoleLabels, agentStepLabels, agentToolLabels, deliveryReasonLabels } from '../../packages/contracts/agent-settings.ts'
import { runStageRegistry } from '../../packages/contracts/agent-recovery.ts'
import { lessonOptions, lessonStatusRegistry, type Work, type Lesson, type WorkPage } from '../../packages/contracts/work-records.ts'
import { planTitles,taskLabels } from '../../packages/contracts/chat-progress.ts'
import type { RunSummary,Timeline } from '../../packages/contracts/work-center.ts'
import type { ProjectPanel } from './work-project-panel.ts'
import type { RunControl } from '../../packages/contracts/run-control.ts'

export const workPanelStyle=`
#workOpen{display:flex;align-items:center;gap:6px;border:1px solid var(--line)}
#workPanel{width:min(650px,100%);background:#fff}
#workPanel .row{flex-wrap:wrap;gap:8px}
#workPanel .row h2{margin-right:auto}
#workPanel section{padding-bottom:0}
#workPanel nav{display:flex;gap:16px;border-bottom:1px solid var(--line);margin-top:10px}
#workPanel nav button{border:0;background:none;border-radius:0;font-weight:500;padding:10px 4px;color:var(--muted)}
#workPanel nav [aria-current=true]{box-shadow:inset 0 -2px var(--blue);color:var(--blue);font-weight:650}
#workPanel button:not(.quiet){padding:6px 10px;font-size:13px}
#workPanel main{flex:1;overflow:auto;overscroll-behavior:contain;padding:0 24px 26px;overflow-wrap:anywhere}
#workPanel article{border-bottom:1px solid var(--line);padding:16px 0;display:grid;min-width:0;gap:8px}
#workPanel article:last-child{border-bottom:none}
#workPanel details{padding:6px 0}
#workPanel summary{cursor:pointer;color:var(--blue);font-size:13px}
#workPanel small{font-size:12px;font-variant-numeric:tabular-nums}
#workPanel pre{white-space:pre-wrap;font:inherit;line-height:1.75;margin:2px 0;background:#f5f7fb;padding:14px;border-radius:10px;overflow-wrap:anywhere}
#workPanel .tag{font-weight:600;color:var(--blue);font-size:13px}
#workPanel .warn{color:#aa3e24}
#workPanel select{font:inherit;max-width:100%;padding:7px;border:1px solid var(--line);border-radius:8px;color:inherit;background:white}
#workPanel .actions{margin:10px 0 0;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
#workPanel .tip{font-size:13px;color:var(--muted);margin-top:14px}
#workPanel .log{border-left:2px solid var(--line);padding-left:12px;margin-top:8px;font-size:13px;line-height:1.9}
#workPanel .branches{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(155px,100%),1fr));gap:6px;margin:2px 0;padding:0;list-style:none}
#workPanel .branches li{display:grid;gap:3px;align-content:start;padding:9px 11px;border-left:3px solid #b8c5d5;background:#f5f7fb;border-radius:4px;font-size:13px}
#workPanel .branches [data-phase="10"]{border-color:var(--blue);color:var(--blue)}
#workPanel .branches [data-phase="20"]{border-color:#308466}
#workPanel .branches [data-phase="30"]{border-color:#aa3e24}
#workPanel .controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-block:4px}
#workPanel .controls small{width:100%}
#workPanel .controls input{width:95px;padding:7px;border-radius:8px;font:inherit;border:1px solid var(--line)}
#workPanel .controls input[hidden]{display:none}
#workNotice{font-size:13px;padding:4px 0;overflow-wrap:anywhere;color:var(--muted)}
@media(max-width:980px){#desk>header{min-height:48px;height:auto;flex-wrap:wrap;gap:6px;padding-block:4px}}
@media(max-width:600px){#workPanel main{padding-inline:16px}#desk>header .brand{margin-right:auto}#desk>header #identity{margin-left:0;display:block;max-width:35vw}#desk>header button{font-size:12px;padding:5px}}
`
export const workButton=`<button id="workOpen" type="button" aria-haspopup="dialog" aria-controls="workPanel"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M7 10l2 2 3-4m2 2h3M7 16h10"/></svg>任务中心</button>`
export const workMarkup=`<dialog id="workPanel" aria-labelledby="workHeading">
<section><div class="row"><h2 id="workHeading">任务中心</h2><button id="workRefresh">刷新</button><button id="workClose" class="quiet" aria-label="关闭任务中心">×</button></div>
<nav aria-label="个人任务"><button data-view="runs">执行记录</button><button data-view="projects">项目中心</button><button data-view="versions">方案版本</button><button data-view="lessons">写作经验</button></nav>
<p role="status" id="workNotice"></p></section><main id="workContent"></main></dialog>`

export const workLabels={
  retry:taskLabels[390],
  plans:planTitles,
  stages:runStageRegistry.labels as Record<number,string>,roles:agentRoleLabels,tools:agentToolLabels,
  reasons:deliveryReasonLabels,steps:agentStepLabels,lessons:lessonStatusRegistry.labels as Record<number,string>,options:lessonOptions,
}
type Request=(path:string,init?:RequestInit)=>Promise<unknown>
export function mountWorkPanel(request:Request,labels:typeof workLabels,copy:(text:string)=>Promise<void>,
  projects:ProjectPanel,fileSummary:()=>string|undefined) {
  const panel=document.getElementById('workPanel') as HTMLDialogElement
  const content=document.getElementById('workContent')!
  const notice=document.getElementById('workNotice')!
  const tabs=Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-view]'))
  let active='runs',page=1
  let epoch=0,writing=false
  let cancel:AbortController|undefined
  let timer:number|undefined
  const cursors=['']
  function el<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='') {
    const node=document.createElement(tag)
    node.textContent=text
    if(cls) node.className=cls
    return node
  }
  function button(text:string,run:()=>void,cls='') {
    const b=el('button',text,cls)
    b.type='button'
    b.onclick=run
    return b
  }
  const date=(raw:string)=>new Date(raw).toLocaleString('zh-CN',{hour12:false})
  const endpoint='agent-center/'
  function clear() {
    window.clearTimeout(timer)
    epoch++
    cancel?.abort()
    content.replaceChildren()
    notice.textContent=''
    writing=false
    page=1
    cursors.splice(1)
  }
  function reset() {
    panel.close()
    clear()
  }
  function change(view:string) {
    if(writing) return
    active=view
    page=1
    cursors.splice(1)
    void show()
  }
  async function mutate(path:string,data:object,next:string) {
    if(writing) return
    window.clearTimeout(timer)
    const current=++epoch
    cancel?.abort()
    cancel=new AbortController()
    writing=true
    notice.textContent='正在保存…'
    try {
      const result=await request(endpoint+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:cancel.signal})
      if(path==='run-controls' && result!==null) throw Error('无法核实操作')
      if(current!==epoch) return
      writing=false
      change(next)
    } catch {
      if(current!==epoch) return
      writing=false
      notice.textContent='未能确认变更。请刷新检查当前版本和生效状态。'
    }
  }
  function options(value?:string) {
    const select=el('select')
    select.setAttribute('aria-label','写作建议')
    for(const item of labels.options) select.add(new Option(item,item,false,item===value))
    return select
  }
  function renderWork(work:Work) {
    const card=el('article')
    const head=el('div','','row')
    head.append(button('返回版本列表',()=>active==='versions'?void show():change('versions')),el('span','版本 '+work.versionNo,'tag'),el('small',date(work.createdAt)))
    if(work.parentId) head.append(button('查看来源版本',()=>void show(work.parentId!)))
    head.append(button('打开所属项目',()=>{active='projects';void show(undefined,false,work)}))
    const actions=el('div','','actions')
    const current=epoch
    actions.append(button('复制成稿',()=>void copy(work.answer).then(()=>{
      if(current===epoch) notice.textContent='已复制成稿'
    },()=>{if(current===epoch) notice.textContent='复制未完成，请手动选择正文。'})))
    actions.append(button('复制跨会话续作指令',()=>void copy('续作项目 '+work.id+'，人数改为18人，其他不变').then(()=>{
      if(current===epoch) notice.textContent='已复制示例。请把人数修改替换为你的要求后再发送。'
    },()=>{if(current===epoch) notice.textContent='复制未完成，请重试。'})),
      el('small','可在本人其他会话粘贴。发送前替换示例中的修改要求，原稿将再次提供给模型。'))
    const selector=options()
    const feedback=el('div','','actions')
    feedback.append(selector,button('保存为待确认经验',()=>void mutate('feedback',{workId:work.id,content:selector.value},'lessons')))
    const remove=button('删除整个项目',()=>{
      if(confirm('将删除这个项目的所有版本和关联经验。聊天原文与用量记录会保留。确认删除？'))
        void mutate('remove-project',{rootId:work.rootId},'versions')
    },'warn')
    card.append(head,el('h3','本轮要求'),el('p',work.question),el('h3','生效条件'),el('p',work.brief),
      el('h3','已交付成稿'),el('pre',work.answer),actions,el('h3','下次写作时希望保留什么？'),feedback,
      el('p','经验需要本人确认后才会使用。','muted'),el('hr'),remove)
    content.append(card)
  }
  function renderLessons(rows:Lesson[]) {
    content.append(el('p','只在文字方案中参考最近启用的三种写作建议。当前要求优先，修改后需重新确认。','tip'))
    if(!rows.length) content.append(el('p','暂无经验。打开已交付的方案版本，可选择一条写作建议。','tip'))
    for(const row of rows) {
      const card=el('article'),actions=el('div','','actions'),select=options(row.content)
      const change=(action:string)=>void mutate('lessons',{id:row.id,versionNo:row.versionNo,action,
        ...action==='edit'?{content:select.value}:{}},'lessons')
      const enabled=row.statusCode===20
      actions.append(button(enabled?'停用':'确认启用',()=>change(enabled?'disable':'enable'),'primary'),
        button('保存修改',()=>change('edit')),button('查看来源',()=>void show(row.workId)),
        button('删除',()=>{if(confirm('确认删除这条写作经验？')) change('delete')},'warn'))
      card.append(el('span',labels.lessons[row.statusCode]+' · '+date(row.changedAt),'tag'),select,actions)
      content.append(card)
    }
  }
  function renderVersions(data:WorkPage) {
    content.append(el('p','方案与聊天分开保存，删除聊天后仍需在此删除项目。同一会话中，紧接上一份成稿可说“预算改为450元，其他不变”或“恢复到第1版”。跨会话时可在项目中心选择版本，直接填入续作草稿。','tip'))
    if(!data.total) content.append(el('p','暂无版本。通过校验并交付的文字方案会保存在这里。','tip'))
    for(const row of data.list) {
      const card=el('article')
      const actions=el('div','','row')
      actions.append(el('span','版本 '+row.versionNo,'tag'),el('small',date(row.createdAt)),button('查看成稿',()=>void show(row.id)))
      card.append(el('h3',row.title),actions)
      content.append(card)
    }
    if(data.total>data.pageSize || page>1) {
      const bar=el('div','','actions')
      if(page>1) bar.append(button('上一页',()=>{page--;void show()}))
      bar.append(el('span','第 '+page+' 页 · 共 '+data.total+' 份'))
      if(page*data.pageSize<data.total) bar.append(button('下一页',()=>{page++;void show()}))
      content.append(bar)
    }
  }
  function drawBranches(card:HTMLElement,row:RunSummary) {
    const groups=row.monitor?.groups
    if(!groups?.length) return
    const list=el('ol','','branches')
    list.setAttribute('aria-label','分工依赖与最近一次执行进度')
    for(const {groupNo,titleCode,after,phaseCode} of groups) {
      const item=el('li')
      item.dataset.phase=String(phaseCode)
      const phase=phaseCode===10?'进行中':phaseCode===20?'已完成':phaseCode===30?'已停止':
        row.stageCode>=50?'未执行':'等待执行'
      item.append(el('strong','分工 '+groupNo+' · '+labels.plans[titleCode]),
        el('small',after.length?'依赖分工 '+after.join('、'):'独立分工'),el('span',phase))
      list.append(item)
    }
    card.append(list)
  }
  function amount(calls:RunSummary['calls'],key:'estimate'|'cost') {
    if(!calls.length || calls.some(c=>c[key]===null)) return '未知'
    let total=0n
    for(const call of calls) {
      const value=call[key]
      if(!value || !/^\d{1,10}(?:\.\d{1,10})?$/u.test(value)) return '未知'
      const [whole,part='']=value.split('.')
      total+=BigInt(whole+part.padEnd(10,'0'))
    }
    const digits=String(total).padStart(11,'0')
    return (digits.slice(0,-10)+'.'+digits.slice(-10)).replace(/\.?0+$/u,'')
  }
  function controls(card:HTMLElement,state:RunControl) {
    const {id,versionNo,stateCode,until,canPause,canAmend}=state
    if(!/^[a-f0-9]{64}$/u.test(id) || !Number.isSafeInteger(versionNo) || ![10,20,30].includes(stateCode)) return
    const bar=el('div','','controls')
    const submit=(actionCode:number,amendment?:string)=>void mutate('run-controls',
      {id,versionNo,actionCode,...amendment?{amendment}:{}},'runs')
    if(canPause) bar.append(button('暂停执行',()=>submit(10)))
    if(stateCode===20) bar.append(el('small','已登记的请求仍需收齐回执，已确认失败前不会补发。'))
    if(stateCode===30 && state.waitCode && state.waitCode!==500) {
      const people=el('input'),amount=el('input')
      const needPeople=state.waitCode!==480,needAmount=state.waitCode!==470
      bar.append(el('small','尚未调用模型。补齐后按原任务继续，截止 '+date(until)))
      for(const [input,label,show] of [[people,'参与人数',needPeople],[amount,'总预算（元）',needAmount]] as const) {
        if(!show) continue
        input.setAttribute('aria-label',label)
        input.placeholder=label
        input.inputMode=input===people?'numeric':'decimal'
        input.maxLength=input===people?5:11
        bar.append(input)
      }
      bar.append(button('补齐并继续',()=>{
        if(needPeople && !/^[1-9]\d{0,4}$/u.test(people.value)) {
          notice.textContent='请填写 1 至 99999 的整数人数。'
          return people.focus()
        }
        if(needAmount && !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/u.test(amount.value)) {
          notice.textContent='总预算请填写非负金额，最多 8 位整数、2 位小数。'
          return amount.focus()
        }
        void mutate('run-controls',{id,versionNo,actionCode:20,answer:{
          ...needPeople?{people:Number(people.value)}:{},...needAmount?{amount:amount.value}:{}}},'runs')
      },'primary'))
    } else if(stateCode===30) {
      if(state.waitCode===500) bar.append(el('small','本批未发出。额度可用后再继续，仍受原任务的步数和时间限制。'))
      bar.append(el('small','断点保留至 '+date(until)+'，继续后仍按原任务的剩余额度执行。'))
      const select=el('select'),people=el('input')
      select.setAttribute('aria-label','继续方式')
      select.add(new Option('按原计划继续',''))
      if(canAmend) {
        if(state.revisionCost) {
          const {minimum,limit}=state.revisionCost
          bar.append(el('small','修改人数后，含已执行步骤至少需要 '+minimum+' 步，本任务上限 '+limit+' 步。'+
            (state.canChangePeople?'':'步数不足，可按原方案继续。')))
        }
        if(state.canChangePeople) select.add(new Option('修改人数，预算不变','people'))
        for(const item of labels.options) select.add(new Option('合稿时'+item,item))
        people.setAttribute('aria-label','新人数')
        people.placeholder='人数'
        people.hidden=true
        people.inputMode='numeric'
        people.maxLength=5
        bar.append(select,people,el('small','每个任务可补充一次。'+
          (state.canChangePeople?'修改人数仅适用于已指定人数的活动预算核算。':'')))
      }
      const resume=button('继续执行',()=>{
        if(select.value==='people' && !/^[1-9]\d{0,4}$/u.test(people.value)) {
          notice.textContent='请填写 1 至 99999 的整数人数。'
          people.focus()
          return
        }
        submit(20,select.value==='people'?'人数改成'+people.value+'人，预算不变':select.value)
      },'primary')
      select.onchange=()=>{
        people.hidden=select.value!=='people'
        resume.textContent=select.value?'补充并继续':'继续执行'
        if(!people.hidden) people.focus()
      }
      bar.append(resume)
    }
    bar.append(button('取消任务',()=>{
      if(confirm('确认取消这个任务？已发送的模型请求仍可能计费。')) submit(30)
    },'warn'))
    card.append(bar)
  }
  // 仅在本页轮询期间复用未变化的卡片。账号切换、主动导航和写操作都会先清空内容。
  const cardRows=new WeakMap<HTMLElement,{id?:string;snapshot:string}>()
  function renderRuns(data:Timeline) {
    const previous=Array.from(content.querySelectorAll('article'))
    const nodes:HTMLElement[]=[el('p','这里显示本人可恢复的文字任务。费用单位为人民币元，估价与实扣分别展示。','tip')]
    if(!data.list.length) nodes.push(el('p','此页暂无任务。','tip'))
    for(const row of data.list) {
      const snapshot=JSON.stringify(row)
      const same=previous.findIndex(node=>cardRows.get(node)?.snapshot===snapshot)
      if(same>=0) {
        nodes.push(previous.splice(same,1)[0])
        continue
      }
      const card=el('article'),head=el('div','','row'),detail=el('details')
      const latest=row.operations.at(-1)
      const retried=row.operations.includes(labels.retry)
      const verified=row.stageCode===40 && (row.workId || row.steps.some(s=>s.kind===270 || s.kind===280))
      const delivered=retried && verified
      const control=row.monitor?.control
      const state=control?.waitCode===500?'等待文字额度':control?.waitCode?'等待补充信息':
        control?.stateCode===30?'已暂停':control?.stateCode===20?'暂停中':
        delivered?'重试后已交付':labels.stages[row.stageCode]??'未知阶段'
      head.append(el('span',state+(row.resumed?' · 已续跑':''),row.stageCode>=50?'warn':'tag'),el('small',date(row.startedAt)))
      if(row.workId) head.append(button('查看成稿',()=>void show(row.workId!)))
      const summary=row.calls.length?(labels.roles[row.calls[0].template]??'文字任务')+' · '+row.calls.length+' 次模型请求':'本地步骤 · 暂无模型请求'
      card.append(head,el('h3',summary))
      if(row.calls.length) card.append(el('small','工具调用 '+row.steps.filter(s=>s.kind===10 && s.tool!==null).length+
        ' 次 · 合计估价 '+amount(row.calls,'estimate')+' · 合计实扣 '+amount(row.calls,'cost')))
      drawBranches(card,row)
      const issue=row.steps.findLast(s=>{
        if(s.reason) return true
        if(s.kind===120) return !verified && control?.waitCode!==500
        if(s.kind===90) return !(delivered || latest===labels.retry && row.stageCode===10)
        return [50,60,70,80,100,110,130,140,150].includes(s.kind)
      })
      if(issue || row.stageCode>=50) card.append(el('p',issue?.reason?labels.reasons[issue.reason]??'待核实':
        issue?labels.steps[issue.kind]??'待核实':state,'warn'))
      else if(latest) card.append(el('p',latest,'muted'))
      if(row.stageCode===60) card.append(el('small','等待外部结果核实。请核对原请求，系统不会自动重发。'))
      else if(!control && issue?.kind===60) card.append(el('small','权限待确认。请联系管理员核对工具授权，原任务已停止。'))
      else if(control?.stateCode===30 && !control.waitCode) card.append(el('small','等待人工确认，可核对分工后继续。'))
      if(control) controls(card,control)
      detail.append(el('summary','计划、步骤与费用'))
      for(const text of row.operations) detail.append(el('p',text,'log'))
      for(const step of row.steps) detail.append(el('p',step.step+' · '+(labels.steps[step.kind]??'步骤 '+step.kind)+
        (step.tool?' · '+(labels.tools[step.tool]??'未知工具'):'')+(step.ms===null?'':' · '+step.ms+' 毫秒'),'log'))
      for(const call of row.calls) detail.append(el('p',call.step+' · '+(labels.roles[call.template]??'模型')+
        ' · '+(call.status===20?'已完成':call.status===10?'已登记':
          retried && row.steps.some(s=>s.step===call.step && s.kind===90)?'服务不可用，费用待核实':'待核实')+
        ' · 估价 '+(call.estimate??'未知')+' · 实扣 '+(call.cost??'未知'),'log'))
      if(row.stageCode===60) detail.append(el('p','结果未确认，系统不会自动重发。','warn'))
      if(control) {
        const prior=previous.find(node=>cardRows.get(node)?.id===control.id)
        detail.open=!!prior?.querySelector('details[open]')
      }
      card.append(detail)
      cardRows.set(card,{id:control?.id,snapshot})
      nodes.push(card)
    }
    const bar=el('div','','actions')
    if(cursors.length>1) bar.append(button('上一页',()=>{cursors.pop();void show()}))
    if(data.nextCursor) bar.append(button('下一页',()=>{cursors.push(data.nextCursor!);void show()}))
    nodes.push(bar)
    // 列表按原消息顺序排列。先删除过期节点，再插入新节点，不摘下正在输入的表单。
    const keep=new Set<Element>(nodes)
    for(const node of Array.from(content.children)) if(!keep.has(node)) node.remove()
    for(const [i,node] of nodes.entries()) {
      const current=content.children.item(i)
      if(node!==current) content.insertBefore(node,current)
    }
  }
  async function show(id?:string,quiet=false,target?:Work) {
    if(writing || !panel.open) return
    window.clearTimeout(timer)
    const current=++epoch
    cancel?.abort()
    cancel=new AbortController()
    if(!quiet) {
      content.replaceChildren()
      content.scrollTop=0
      notice.textContent='正在读取…'
    }
    for(const tab of tabs) tab.setAttribute('aria-current',String(tab.dataset.view===active))
    const cursor=cursors.at(-1)
    const path=id?'versions/'+encodeURIComponent(id):active==='versions'?'versions?pageNum='+page:
      active==='runs'?'runs?monitor=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''):active
    try {
      if(active==='projects' && !id) {
        await projects({request,labels,signal:cancel.signal,content,notice,panel,fileSummary,el,button,date,
          target,detail:id=>void show(id),reset})
        return
      }
      const data=await request(endpoint+path,{signal:cancel.signal})
      if(current!==epoch || !panel.open) return
      const top=content.scrollTop
      if(!quiet) {
        content.replaceChildren()
        notice.textContent=''
      }
      if(id) renderWork(data as Work)
      else if(active==='versions') renderVersions(data as WorkPage)
      else if(active==='lessons') renderLessons(data as Lesson[])
      else {
        const runs=data as Timeline
        renderRuns(runs)
        if(quiet) content.scrollTop=top
        // 只轮询只读流水。其他任务等待人工输入时，运行中的任务仍可更新到交付。
        if(runs.list.some(r=>r.stageCode===30 || r.monitor?.control && r.monitor.control.stateCode!==30))
          timer=window.setTimeout(()=>void show(undefined,true),2500)
      }
    } catch {
      if(current!==epoch) return
      if(!quiet) content.replaceChildren()
      notice.textContent='无法读取当前记录，请刷新后再试。'
    }
  }
  for(const tab of tabs) tab.onclick=()=>change(tab.dataset.view!)
  document.getElementById('workRefresh')!.onclick=()=>change(active)
  document.getElementById('workClose')!.onclick=reset
  panel.oncancel=clear
  document.getElementById('workOpen')!.onclick=()=>{panel.showModal();change('runs')}
  document.getElementById('projectOpen')!.onclick=()=>{panel.showModal();change('projects')}
  return {reset}
}
