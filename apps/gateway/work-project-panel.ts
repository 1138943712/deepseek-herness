import { projectContext } from '../../packages/contracts/project-context.ts'
import { isWorkId, type Lesson, type Work, type WorkPage, type WorkSummary } from '../../packages/contracts/work-records.ts'

export const projectButton=`<button id="projectOpen" type="button" aria-haspopup="dialog" aria-controls="workPanel">
<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 7V4h7l3 3h8v13H3zM3 10h18M8 15h8"/></svg>项目中心</button>`

export const projectStyle=`
#projectOpen{display:flex;align-items:center;gap:5px;color:var(--blue);background:#eef3ff;border:1px solid #ccdaff;font-weight:600}
#projectOpen svg{width:16px;height:16px}
#workPanel .project{gap:12px}
#workPanel .project h3{font-size:16px;line-height:1.5}
#workPanel .project .section{padding:12px 14px;border:1px solid var(--line);border-radius:12px;display:grid;gap:10px;min-width:0}
#workPanel .project .lead{background:#f3f6ff;border-color:#dce4ff}
#workPanel .project .entry{display:grid;gap:4px}
#workPanel .project .entry p{white-space:pre-wrap}
#workPanel .project label{font:inherit;margin:0}
#workPanel .project input{font:inherit;width:100%;height:38px;padding-inline:10px}
#workPanel .project .pair{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#workPanel .project small{display:block;line-height:1.7}
#workPanel .project .compare{border-left:3px solid #8ba3f3;border-radius:0 8px 8px 0}
@media(max-width:1160px){#desk>header{min-height:48px;height:auto;flex-wrap:wrap;gap:6px;padding-block:4px}}
@media(max-width:480px){
  #workPanel nav{gap:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}
  #workPanel nav button:not(.quiet){padding:10px 0;font-size:12px}
  #workPanel .project .section{padding:10px}
  #workPanel .project .pair select{max-width:100%}
}
`

interface PanelOptions {
  request:(path:string,init?:RequestInit)=>Promise<unknown>
  signal:AbortSignal
  labels:{lessons:Record<number,string>;options:readonly string[]}
  content:HTMLElement
  notice:HTMLElement
  panel:HTMLDialogElement
  fileSummary:()=>string|undefined
  el:<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,cls?:string)=>HTMLElementTagNameMap[K]
  button:(text:string,click:()=>void,cls?:string)=>HTMLButtonElement
  date:(raw:string)=>string
  target?:WorkSummary
  detail:(id:string)=>void
  reset:()=>void
}
export type ProjectPanel=(options:PanelOptions)=>Promise<void>

/** 每次切换页签、关闭或登出均废弃这个实例。只按本人版本列表分组，选中后才读取成稿。 */
async function mountProjects(options:PanelOptions,context:ReturnType<typeof projectContext>,validId:typeof isWorkId) {
  const {request,signal,labels,content,notice,panel,el,button,date,fileSummary,target}=options
  const groups=new Map<string,WorkSummary[]>()
  const index=new Map<string,WorkSummary>()
  let page=0,total=0,limit=0,busy=false
  const active=()=>!signal.aborted && panel.open
  const get=async(path:string)=>{
    signal.throwIfAborted()
    const value=await request('agent-center/'+path,{signal})
    signal.throwIfAborted()
    return value
  }
  async function action(run:()=>Promise<void>) {
    if(busy || !active()) return
    busy=true
    notice.textContent='正在核对项目版本…'
    content.inert=true
    try {
      await run()
      if(active()) notice.textContent=''
    } catch {
      if(active()) {
        content.replaceChildren()
        notice.textContent='无法核实项目版本。请刷新后重新选择。'
      }
    } finally {
      busy=false
      if(active()) content.inert=false
    }
  }
  signal.addEventListener('abort',()=>{content.inert=false},{once:true})
  async function next() {
    const result=await get('versions?pageNum='+(page+1)) as WorkPage
    if(result.pageNum!==page+1 || !Number.isSafeInteger(result.total) || result.total<0 ||
      !Number.isSafeInteger(result.pageSize) || result.pageSize<1 || result.pageSize>100 ||
      page && (result.total!==total || result.pageSize!==limit) ||
      !Array.isArray(result.list) || result.list.length!==Math.min(result.pageSize,result.total-index.size))
      throw Error('版本列表已变更')
    for(const row of result.list) {
      if(!validId(row.id) || !validId(row.rootId) || index.has(row.id) || !Number.isSafeInteger(row.versionNo) ||
        row.versionNo<1 || typeof row.title!=='string' || !row.title.trim() || !Number.isFinite(Date.parse(row.createdAt)) ||
        (row.versionNo===1 ? row.rootId!==row.id || row.parentId!==null : row.rootId===row.id || !validId(row.parentId)))
        throw Error('版本信息异常')
      const entries=groups.get(row.rootId)??[]
      entries.push(row)
      groups.set(row.rootId,entries)
      index.set(row.id,row)
    }
    page=result.pageNum
    total=result.total
    limit=result.pageSize
  }
  async function read(row:WorkSummary) {
    const work=await get('versions/'+row.id) as Work
    if(work.id!==row.id || work.rootId!==row.rootId || work.versionNo!==row.versionNo || work.parentId!==row.parentId ||
      ![work.question,work.brief,work.answer].every(text=>typeof text==='string' && text.trim() && text.length<=262144))
      throw Error('版本不匹配')
    return work
  }
  function list() {
    if(!active()) return
    content.replaceChildren()
    content.scrollTop=0
    content.append(el('p',total?'按项目归集本人已交付的文字方案。打开后可对比版本、下载成稿或继续修改。':
      '暂无项目。通过校验并交付的文字方案会显示在这里。','tip'))
    for(const versions of groups.values()) {
      const current=versions.reduce((a,b)=>a.versionNo>b.versionNo?a:b)
      const first=versions.find(v=>v.versionNo===1)
      const card=el('article','','project')
      const row=el('div','','row')
      row.append(el('span','第 '+current.versionNo+' 版','tag'),el('small',date(current.createdAt)))
      const select=button('打开项目',()=>void action(()=>open(current)))
      row.append(select)
      card.append(el('h3',first?.title??current.title),row)
      content.append(card)
    }
    if(index.size<total) {
      const row=el('div','','actions')
      row.append(button('加载更多项目',()=>void action(async()=>{await next();list()})),
        el('small','已归集 '+index.size+' / '+total+' 份成稿'))
      content.append(row)
    }
  }
  async function open(row:WorkSummary) {
    // 新稿按时间倒序分页。读取至选中项目的版本链齐全为止，不向网关传员工身份。
    const complete=()=>{
      const entries=groups.get(row.rootId)
      return entries && index.has(row.id) && entries.every(v=>v.versionNo<=entries.length)
    }
    while(index.size<total && !complete()) await next()
    const versions=groups.get(row.rootId)?.sort((a,b)=>b.versionNo-a.versionNo)
    if(!versions || !index.has(row.id) || versions.some((v,i)=>v.versionNo!==versions.length-i ||
      v.parentId!==null && index.get(v.parentId)?.rootId!==row.rootId)) throw Error('版本链不完整')
    const [work,all]=await Promise.all([read(row),get('lessons') as Promise<Lesson[]>])
    if(!Array.isArray(all)) throw Error('经验列表格式错误')
    const lessons=all.filter(item=>index.get(item.workId)?.rootId===row.rootId &&
      labels.options.includes(item.content) && Object.hasOwn(labels.lessons,item.statusCode))
    if(active()) show(versions,work,lessons)
  }
  function download(work:Work) {
    if(!active() || busy) return
    const link=el('a')
    const url=URL.createObjectURL(new Blob([work.answer],{type:'text/plain;charset=utf-8'}))
    link.href=url
    link.download='项目成稿-第'+work.versionNo+'版.txt'
    link.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  // 与文件分析相同，只给当前空白输入框派发一次粘贴事件，不覆盖、不自动发送。
  function draft(row:WorkSummary,instruction:string) {
    if(!active() || busy || index.get(row.id)?.rootId!==row.rootId) return
    const doc=document.querySelector<HTMLIFrameElement>('iframe#workspace')?.contentDocument,win=doc?.defaultView
    const editor=Array.from(doc?.querySelectorAll<HTMLElement>('[data-composer-card] [data-composer-input][contenteditable="true"]')??[])
      .find(item=>!item.closest('[data-sidebar-chat]') && item.getClientRects().length>0)
    const card=editor?.closest('[data-composer-card]')
    if(!doc || !win || !editor || editor.innerText.trim() || !card || card.querySelector('[data-image-ref]')) {
      notice.textContent='请打开工作区，清空已有聊天草稿和参考图后再继续。'
      return
    }
    const text='续作项目 '+row.id+'，'+instruction
    const clipboardData=new win.DataTransfer()
    clipboardData.setData('text/plain',text)
    panel.close()
    editor.focus()
    doc.getSelection()?.collapse(editor,0)
    editor.dispatchEvent(new win.ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
    if(editor.innerText.includes(text)) {options.reset();return}
    win.requestAnimationFrame(()=>{
      if(signal.aborted || panel.open) return
      if(editor.isConnected && editor.innerText.includes(text)) {options.reset();return}
      panel.showModal()
      notice.textContent='未确认草稿已填入，请检查当前聊天输入框。'
    })
  }
  function counts() {
    // 仅从本次已完成分析的摘要重建白名单计数，不读取页面文本、表头、文件名或任何原始值。
    const summary=fileSummary()??''
    const matched=/共 (\d{1,5}) 条，(?:匹配|符合条件) (\d{1,5}) 条/u.exec(summary)
    if(!matched) return
    const fields=summary.match(/(?:空白格 \d+ 个|重复 \d+ 组|分组数 \d+|匹配正文共 \d+ 个非空白字符)/gu)??[]
    return ['本地数据分析，共 '+matched[1]+' 条，匹配 '+matched[2]+' 条',...fields].join('，')
  }
  function edits(work:Work) {
    const section=el('div','','section')
    const bar=el('div','','pair'),type=el('select'),input=el('input')
    type.setAttribute('aria-label','续作方式')
    input.setAttribute('aria-label','续作内容')
    input.autocomplete='off'
    for(const heading of ['修改要求','项目资料','项目决策','项目约束','项目待办']) type.add(new Option(heading,heading))
    function hint() {
      input.placeholder=type.value==='修改要求'?'人数改为18人，其他不变':'输入'+type.value+'（2 至 100 字）'
      input.maxLength=type.value==='修改要求'?200:100
    }
    type.onchange=hint
    hint()
    bar.append(type,button('填入聊天草稿',()=>{
      const value=input.value.trim()
      const custom=type.value==='修改要求'
      if(!value || value.includes('续作项目') || !custom && !/^[\p{Script=Han}A-Za-z0-9 、，,。]{2,100}$/u.test(value.normalize('NFKC'))) {
        notice.textContent=custom?'请填写本次要求，无需输入项目编号。':'资料请使用 2 至 100 个汉字、英文字母、数字、空格、逗号、句号或顿号。'
        input.focus()
        return
      }
      draft(work,custom?value:type.value+'：'+value)
    }))
    if(counts()) bar.append(button('引用本地分析计数',()=>{
      const value=counts()
      if(!value) {notice.textContent='请在数据分析中重新核对结果。';return}
      if(input.value.trim()) {notice.textContent='请先清空续作内容，避免覆盖。';return}
      type.value='项目资料'
      hint()
      input.value=value
      input.focus()
    }))
    section.append(el('strong','补充项目或调整要求'),bar,input,
      el('small','支持修改人数、预算、时间、单个章节，或输入“继续昨天的任务”。只填入草稿，发送前请检查，勿输入隐私或凭据。'))
    return section
  }
  function show(versions:WorkSummary[],work:Work,lessons:Lesson[]) {
    const current=versions[0],card=el('article','','project')
    const version=(v:WorkSummary)=>'第 '+v.versionNo+' 版'
    const picker=(label:string,items:WorkSummary[],initial:string)=>{
      const menu=el('select')
      menu.setAttribute('aria-label',label)
      for(const v of items) menu.add(new Option(version(v),v.id,false,initial===v.id))
      return menu
    }
    const head=el('div','','row')
    head.append(button('返回项目列表',list),el('span','共 '+versions.length+' 版','tag'),el('small',date(work.createdAt)))
    const lead=el('div','','section lead'),bar=el('div','','pair')
    const activeVersion=picker('查看版本',versions,work.id)
    activeVersion.onchange=()=>void action(async()=>{
      const other=await read(index.get(activeVersion.value)!)
      if(active()) show(versions,other,lessons)
    })
    bar.append(activeVersion,button('继续该项目',()=>draft(work,'继续该项目'),'primary'),button('下载成稿',()=>download(work)))
    lead.append(el('h3',versions.at(-1)!.title),bar,
      el('small','以'+version(work)+'为续作来源。只填入聊天草稿，发送后原稿和项目条件可能再次提供给模型。'))
    const overview=el('div','','section')
    const {goal,entries}=context.sections(work.brief)
    overview.append(el('strong','项目目标'),el('p',goal))
    for(const heading of context.headings) {
      const cell=el('div','','entry'),items=entries.filter(e=>e.heading===heading)
      cell.append(el('strong',heading))
      if(!items.length) cell.append(el('small','暂无'))
      for(const item of items) {
        const row=el('div','','pair')
        row.append(el('p',item.text))
        if(heading==='项目待办') row.append(button('标记完成',()=>draft(work,'完成待办：'+item.text)))
        cell.append(row)
      }
      overview.append(cell)
    }
    const memory=el('div','','section')
    memory.append(el('strong','项目记忆'),el('small','项目约束随所选版本保留。以下经验来自本项目，启用后也可用于其他文字方案。'))
    if(!lessons.length) memory.append(el('p','暂无关联写作经验。','muted'))
    for(const item of lessons) {
      const origin=index.get(item.workId)!
      memory.append(el('p',version(origin)+' · '+labels.lessons[item.statusCode]+' · '+item.content))
    }
    const answer=el('div','','section')
    answer.append(el('strong',version(work)+'成稿'),el('pre',work.answer),
      button('查看原始要求与管理经验',()=>options.detail(work.id)))
    card.append(head,lead)
    if(versions.length>1) {
      const compare=el('div','','section'),controls=el('div','','pair'),result=el('pre','','compare')
      const rest=versions.filter(v=>v.id!==work.id)
      const pickerBefore=picker('对比版本',rest,rest.find(v=>v.versionNo<work.versionNo)?.id??rest[0].id)
      result.hidden=true
      const compareButton=button('对比成稿',()=>void action(async()=>{
        const prior=await read(index.get(pickerBefore.value)!)
        if(!active()) return
        result.textContent=context.compare(prior,work)
        result.hidden=false
      }))
      const restore=button('',()=>{
        const selected=work.id===current.id?index.get(pickerBefore.value)!:work
        draft(current,'恢复到第'+selected.versionNo+'版')
      })
      function select() {
        result.hidden=true
        result.textContent=''
        const selected=work.id===current.id?index.get(pickerBefore.value)!:work
        restore.textContent='恢复第'+selected.versionNo+'版'
      }
      pickerBefore.onchange=select
      select()
      controls.append(pickerBefore,el('span','→ '+version(work)),compareButton,restore)
      compare.append(el('strong','版本对比与恢复'),controls,
        el('small','对比在本地完成。恢复只填入草稿，发送后保存为新版本，保留原稿。'),result)
      card.append(compare)
    }
    card.append(edits(work),overview,memory,answer)
    content.replaceChildren(card)
    content.scrollTop=0
  }
  await action(async()=>{
    await next()
    if(target) await open(target)
    else list()
  })
}

export const projectMount='function(options){return ('+mountProjects.toString()+')(options,('+projectContext.toString()+')(),'+isWorkId.toString()+')}'
