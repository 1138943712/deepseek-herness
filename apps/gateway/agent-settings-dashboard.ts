import type { agentStepCodes, AgentDay, AgentCosts, AgentCostGroup } from '../../packages/contracts/agent-settings.ts'

/** 两个独立的管理汇总共用 DOM 构造，所有内容只渲染为文本。 */
export function dashboardElements(root:HTMLElement) {
  const number=(n:number|bigint|null)=>n===null?'—':n.toLocaleString('zh-CN')
  function element<K extends keyof HTMLElementTagNameMap>(name:K,parent:HTMLElement,text='') {
    const child=document.createElement(name)
    child.textContent=text
    parent.append(child)
    return child
  }
  function table(parent:HTMLElement,caption:string,columns:string[],rows:string[][]) {
    const box=element('div',parent)
    box.className='scroll'
    box.tabIndex=0
    const grid=element('table',box)
    element('caption',grid,caption)
    const heading=element('tr',element('thead',grid))
    for (const label of columns) element('th',heading,label).scope='col'
    const body=element('tbody',grid)
    for (const row of rows) {
      const tr=element('tr',body)
      for (const col of row) element('td',tr,col)
    }
  }
  root.replaceChildren()
  const metrics=element('div',root)
  metrics.className='metrics'
  function metric(label:string,value:string,note:string) {
    const cell=element('div',metrics)
    element('p',cell,label)
    element('strong',cell,value)
    element('p',cell,note)
  }
  return {number,element,table,metric}
}

export function renderDashboard(
  root:HTMLElement,days:AgentDay[],steps:typeof agentStepCodes,labels:Record<number,string>,tools:Record<number,string>,
  create:typeof dashboardElements,
) {
  const {number,element,table,metric}=create(root)
  const ratio=(n:number,total:number)=>total?(100*n/total).toFixed(1)+'%':'—'
  const duration=(ms:number|null)=>ms===null?'—':ms<1000?ms+' ms':(ms/1000).toFixed(1)+' 秒'
  const today=days[0]
  metric('今日任务',number(today.tasks),number(today.pending)+' 进行中 · '+number(today.unconfirmed)+' 待核实')
  metric('交付率',ratio(today.delivered,today.tasks),number(today.delivered)+' 已交付 · 平均 '+duration(today.avgMs))
  metric('模型步骤成功率',ratio(today.completed,today.steps),number(today.completed)+' 完成 / '+number(today.steps)+' 登记')
  metric('已知输入 / 输出',number(today.inputTokens)+' / '+number(today.outputTokens),'Token · '+number(today.unknownTokens)+' 步用量不全')
  table(root,'每日执行统计',['日期','交付 / 任务','交付率','交付均耗时','恢复交付 / 接管','完成 / 登记','步骤成功率','输入 / 输出','用量不全'],
    days.map(day=>[day.day,day.delivered+' / '+day.tasks,ratio(day.delivered,day.tasks),duration(day.avgMs),
      day.recovered+' / '+day.resumed,day.completed+' / '+day.steps,ratio(day.completed,day.steps),
      number(day.inputTokens)+' / '+number(day.outputTokens),number(day.unknownTokens)]))
  element('p',root,'任务按收到原消息的日期统计，耗时含等待和中断。模型步骤按登记日统计。比例分母包含未结束项。横线表示暂无样本或用量未知。')
  const detail=element('div',root)
  detail.className='row detail'
  element('h3',detail,'步骤与异常')
  const select=element('select',detail)
  select.setAttribute('aria-label','查看日期')
  for (const day of days) element('option',select,day.day)
  const output=element('div',root)
  function render(day:AgentDay) {
    output.replaceChildren()
    const totals=(kind:number)=>day.events.reduce((acc,e)=>acc+(e.kind===kind?e.count:0),0)
    element('p',output,'纠错 '+totals(steps.correction)+' 次 · 重新规划 '+totals(steps.replan)+' 次 · 只读重试 '+
      totals(steps.retry)+' 次 · 待核实任务 '+day.unconfirmed+' 个 · 待核实模型请求 '+day.pendingSteps+' 次')
    const rows=(events:AgentDay['events'])=>events.map(event=>[
      labels[event.kind]??'未知状态 '+event.kind,event.tool===null?'—':tools[event.tool]??'未知工具 '+event.tool,
      number(event.count),duration(event.avgMs)])
    element('p',output,'自主协作 '+number(totals(steps.auto_team))+' 次 · 本地完成 '+number(totals(steps.local_result))+' 次')
    const qualityKinds:number[]=[steps.constraints_saved,steps.quality_pass,steps.quality_repair,steps.quality_clarify]
    if (qualityKinds.some(kind=>totals(kind)>0))
      element('p',output,qualityKinds.map(kind=>labels[kind]+' '+number(totals(kind))+' 次').join(' · '))
    const diagnosticKinds:number[]=[steps.malformed_call,steps.nonempty_args,steps.duplicate_call,steps.multiple_calls,
      steps.wrong_tool,steps.bad_assignment,steps.bad_reply]
    const diagnostic=day.events.filter(e=>diagnosticKinds.includes(e.kind))
    const errors=day.events.filter(e=>e.kind!==steps.tool && e.kind!==steps.model &&
      e.kind!==steps.correction && e.kind!==steps.replan && e.kind!==steps.retry &&
      e.kind!==steps.auto_team && e.kind!==steps.local_result && !diagnosticKinds.includes(e.kind) && !qualityKinds.includes(e.kind))
    const completed=day.events.filter(e=>e.kind===steps.tool || e.kind===steps.model)
    const columns=['类别','工具','次数','平均耗时']
    if (diagnostic.length) {
      table(output,'协作异常明细',columns,rows(diagnostic))
      element('p',output,'按事件统计。同一步骤可同时记录异常类别与待核实状态，请勿相加作为失败请求数。')
    }
    if (errors.length) table(output,'异常汇总',columns,rows(errors))
    else if (!diagnostic.length) element('p',output,'当日暂无异常记录。')
    if (completed.length) table(output,'工具与模型耗时',columns,rows(completed))
    else element('p',output,'当日暂无完成步骤的计时记录。')
  }
  select.onchange=()=>render(days[select.selectedIndex])
  render(today)
}

/** 估价和实扣各自汇总已知记录，金额统一放大 10^10 后用整数加总，保留确认的零。 */
export function renderCosts(
  root:HTMLElement,data:AgentCosts,roles:Record<number,string>,prices:Record<number,string>,create:typeof dashboardElements,
) {
  const {number,element,table,metric}=create(root)
  const groups=data.groups
  function units(value:string|null) {
    if (value===null) return null
    const [whole,fraction='']=value.split('.')
    return BigInt(whole+fraction.padEnd(10,'0'))
  }
  function yuan(value:bigint|null) {
    if (value===null) return '—'
    const digits=value.toString().padStart(11,'0')
    const fraction=digits.slice(-10).replace(/0+$/u,'')
    return '¥'+digits.slice(0,-10)+(fraction?'.'+fraction:'')
  }
  function amount(key:'estimatedCost'|'failedEstimatedCost'|'cost') {
    let total:bigint|null=null
    for (const r of groups) {
      const value=units(r[key])
      if (value!==null) total=(total??0n)+value
    }
    return yuan(total)
  }
  function count(read:(r:AgentCostGroup)=>number) {
    return number(groups.reduce((total,r)=>total+BigInt(read(r)),0n))
  }
  metric('登记调用',count(r=>r.calls),count(r=>r.completed)+' 成功 · '+count(r=>r.failed)+' 异常 · '+count(r=>r.pending)+' 待核实')
  metric('已知估价',amount('estimatedCost'),count(r=>r.calls-r.estimateCount)+' 笔未估价')
  metric('其中异常估价',amount('failedEstimatedCost'),count(r=>r.failed-r.failedEstimateCount)+' 笔异常未估价')
  metric('已对账实扣',amount('cost'),count(r=>r.calls-r.billedCount)+' 笔未对账')
  const fees=element('button',root,'费用明细')
  const tokens=element('button',root,'Token 用量')
  fees.type=tokens.type='button'
  const output=element('div',root)
  function show(usage:boolean) {
    fees.setAttribute('aria-pressed',String(!usage))
    tokens.setAttribute('aria-pressed',String(usage))
    output.replaceChildren()
    const columns=usage?['输入','输出','缓存命中','未命中','用量不全 / 缓存未知']:
      ['调用','成功 / 异常 / 待核实','已知估价','异常估价','已对账实扣','未估价 / 未对账']
    const rows=groups.map(r=>{
      const role=(roles[r.templateVersion]??'其他角色')+' · '+r.templateVersion
      const price=r.priceVersion===null?'未定价':(prices[r.priceVersion]??'其他')+' · '+r.priceVersion
      if (usage) return [role,price,number(r.inputTokens),number(r.outputTokens),number(r.cacheHitTokens),
        number(r.cacheMissTokens),number(r.calls-r.usageCount)+' / '+number(r.calls-r.cacheCount)]
      return [role,price,number(r.calls),[r.completed,r.failed,r.pending].map(number).join(' / '),
        yuan(units(r.estimatedCost)),yuan(units(r.failedEstimatedCost)),yuan(units(r.cost)),
        number(r.calls-r.estimateCount)+' / '+number(r.calls-r.billedCount)]
    })
    table(output,usage?'按角色查看用量':'按角色查看费用',['角色 / 模板','价格版本',...columns],rows)
    element('p',output,usage?'Token 仅累计已知值。用量不全和缓存未知按调用笔数统计，两者可能重叠。':
      '按调用登记时间统计，仅累计已知金额。异常估价已包含在已知估价内。横线表示暂无数据，实际费用以对账结果为准。')
  }
  fees.onclick=()=>show(false)
  tokens.onclick=()=>show(true)
  show(false)
}
