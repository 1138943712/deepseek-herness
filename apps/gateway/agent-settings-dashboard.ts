import type { qualityBoard } from './agent-quality-board.ts'
import type { agentStepCodes, AgentDay, AgentCosts, AgentCostGroup, AgentDeliveries, AgentDeliveryGroup,
  deliveryOutcomeCodes } from '../../packages/contracts/agent-settings.ts'

/** 独立管理汇总共用 DOM 构造，所有内容只渲染为文本。 */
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
    return body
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
  // 单笔与整轮费用统一放大 10^10 后用整数加总。保留实扣零，全未知时显示横线。
  function units(value:string) {
    const [whole,fraction='']=value.split('.')
    return BigInt(whole+fraction.padEnd(10,'0'))
  }
  function money(values:(string|null)[]) {
    let total:bigint|null=null
    for (const value of values) if (value!==null) total=(total??0n)+units(value)
    if (total===null) return '—'
    const digits=total.toString().padStart(11,'0')
    const fraction=digits.slice(-10).replace(/0+$/u,'')
    return '¥'+digits.slice(0,-10)+(fraction?'.'+fraction:'')
  }
  return {number,element,table,metric,money}
}

export function renderDashboard(
  root:HTMLElement,days:AgentDay[],steps:typeof agentStepCodes,labels:Record<number,string>,tools:Record<number,string>,
  create:typeof dashboardElements,quality:ReturnType<typeof qualityBoard>,
) {
  const selected=root.querySelector('select')?.value
  const {number,element,table,metric}=create(root)
  const ratio=(n:number,total:number)=>total?(100*n/total).toFixed(1)+'%':'—'
  const duration=(ms:number|null)=>ms===null?'—':ms<1000?ms+' ms':(ms/1000).toFixed(1)+' 秒'
  const today=days[0]
  metric('今日任务',number(today.tasks),number(today.pending)+' 进行中 · '+number(today.unconfirmed)+' 待核实')
  metric('交付率',ratio(today.delivered,today.tasks),number(today.delivered)+' 已交付 · 平均 '+duration(today.avgMs))
  metric('模型步骤成功率',ratio(today.completed,today.steps),number(today.completed)+' 完成 / '+number(today.steps)+' 登记')
  metric('已知输入 / 输出',number(today.inputTokens)+' / '+number(today.outputTokens),'Token · '+number(today.unknownTokens)+' 步用量不全')
  const board=element('div',root)
  board.id='quality'
  const stats=[...days.map(day=>quality.reviews([day],steps)),quality.reviews(days,steps)]
  const grid=table(board,'每日运行质量',['上海日期','终审次数','直接通过','修正通过','澄清或拦截','接管后交付','工具完成次数'],
    stats.map((row,i)=>[days[i]?.day??'七日合计',number(row.reviewed),number(row.pass)+' · '+row.passRate,
      number(row.repair)+' · '+row.repairRate,number(row.clarify),
      number(row.recovered)+' / '+number(row.resumed)+' · '+row.recoveryRate,number(row.tools)]))
  const buttons:HTMLButtonElement[]=[]
  for(const [index,stat] of stats.entries()) {
    const row=grid.rows[index]
    if(stat.reviewed) {
      const meter=element('meter',row.cells[2])
      meter.setAttribute('aria-hidden','true')
      meter.value=Number(stat.pass)/Number(stat.reviewed)
    }
    if(days[index]) {
      row.cells[0].replaceChildren()
      const choose=element('button',row.cells[0],days[index].day)
      choose.type='button'
      choose.setAttribute('aria-controls','quality-detail')
      choose.setAttribute('aria-label','查看 '+days[index].day+' 的步骤与异常')
      buttons.push(choose)
    }
  }
  element('p',board,'点击日期可查看当天步骤与异常。直接通过、修正通过和澄清或拦截按终审发生日统计，两项通过率均以当日终审次数为分母。')
  const note=element('details',board)
  element('summary',note,'统计口径')
  element('p',note,'直接通过指终审记录为通过，之前可能有服务重试。修正通过包含校验改稿、重新规划及分工纠错。终审结果只反映运行流程，语义准确率需另行评测。')
  element('p',note,'接管后交付按原消息日期分组，分母为曾经恢复接管的任务数。工具次数按完成事件计，同一任务可多次调用。七日比例由汇总次数计算，横线表示无样本。')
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
  output.id='quality-detail'
  output.setAttribute('aria-live','polite')
  function render(day:AgentDay) {
    output.replaceChildren()
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(day===days[i])))
    const totals=(kind:number)=>day.events.reduce((acc,e)=>acc+(e.kind===kind?e.count:0),0)
    const blocked=totals(steps.budget)
    const outages=totals(steps.unavailable)+totals(steps.timeout)
    if(blocked || outages || day.unconfirmed)
      element('strong',output,'需关注 · 预算耗尽 '+blocked+' 次 · 服务异常或超时 '+outages+' 次 · 待核实 '+day.unconfirmed+' 个任务')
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
  buttons.forEach((button,i)=>{
    button.onclick=()=>{
      select.selectedIndex=i
      render(days[i])
      detail.scrollIntoView({block:'start'})
      select.focus({preventScroll:true})
    }
  })
  select.selectedIndex=Math.max(0,days.findIndex(day=>day.day===selected))
  render(days[select.selectedIndex])
}

/** 估价和实扣各自汇总已知记录。 */
export function renderCosts(
  root:HTMLElement,data:AgentCosts,roles:Record<number,string>,prices:Record<number,string>,create:typeof dashboardElements,
) {
  const {number,element,table,metric,money}=create(root)
  const groups=data.groups
  function amount(key:'estimatedCost'|'failedEstimatedCost'|'cost') {
    return money(groups.map(r=>r[key]))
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
        money([r.estimatedCost]),money([r.failedEstimatedCost]),money([r.cost]),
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

/** 按轮次主因汇总。已交付中也可能有失败调用，不能把调用异常数等同于未交付轮数。 */
export function renderDeliveries(
  root:HTMLElement,data:AgentDeliveries,codes:typeof deliveryOutcomeCodes,
  outcomes:Record<number,string>,reasons:Record<number,string>,create:typeof dashboardElements,quality:ReturnType<typeof qualityBoard>,
) {
  const {number,element,table,metric,money}=create(root)
  const groups=data.groups
  const undelivered=groups.filter(group=>group.outcomeCode===codes.undelivered)
  function count(rows:readonly AgentDeliveryGroup[],field:'runs'|'calls'|'failedCalls'|'estimateCount'|'billedCount'|'unestimatedRuns'|'unbilledRuns') {
    return number(rows.reduce((total,row)=>total+BigInt(row[field]),0n))
  }
  const runs=(code:number)=>count(groups.filter(group=>group.outcomeCode===code),'runs')
  const calls=count(undelivered,'calls')
  const hasCalls=undelivered.some(row=>row.calls>0)
  metric('成稿交付（轮）',runs(codes.delivered),'共 '+count(groups,'runs')+' 轮 · 待交付 '+runs(codes.pending)+' · 结果未知 '+runs(codes.unknown))
  metric('未交付（轮）',count(undelivered,'runs'),calls+' 笔调用 · '+count(undelivered,'failedCalls')+' 笔模型异常')
  metric('未交付已知估价',money(undelivered.map(row=>row.estimatedCost)),
    hasCalls?count(undelivered,'estimateCount')+' / '+calls+' 笔 · '+count(undelivered,'unestimatedRuns')+' 轮缺估价':'无相关调用')
  metric('未交付已对账实扣',money(undelivered.map(row=>row.cost)),
    hasCalls?count(undelivered,'billedCount')+' / '+calls+' 笔 · '+count(undelivered,'unbilledRuns')+' 轮未对账':'无相关调用')
  const {done,top,estimate,actual,undelivered:failed}=quality.delivery(data,codes)
  const results=element('div',root)
  results.id='quality-cost'
  function highlight(label:string,value:string,note:string) {
    const cell=element('div',results)
    element('p',cell,label)
    element('strong',cell,value)
    element('p',cell,note)
  }
  const coverage=(count:number)=>done?.calls?number(count)+' / '+number(done.calls)+' 笔':done?'无调用':'暂无交付'
  highlight('已交付每轮平均估价',estimate,coverage(done?.estimateCount??0)+' · 估价覆盖')
  highlight('已交付每轮平均实扣',actual,coverage(done?.billedCount??0)+' · 对账覆盖')
  highlight('最常见未交付主因',top?.reasonCode?reasons[top.reasonCode]??'未知状态 '+top.reasonCode:'—',
    top?number(top.runs)+' / '+number(failed)+' 轮':'暂无未交付记录')
  element('p',root,'近 24 小时均价仅计已交付轮次，含这些轮次内的异常调用。估价与实扣分别计算，覆盖不全或无调用时显示横线。')
  const rows=groups.map(row=>{
    const result=outcomes[row.outcomeCode]??'未知状态 '+row.outcomeCode
    const reason=row.reasonCode===null?'':(reasons[row.reasonCode]??'未知状态 '+row.reasonCode)
    const coverage=(n:number)=>row.calls?number(n)+' / '+number(row.calls):'—'
    return [reason?result+' · '+reason:result,number(row.runs),number(row.calls)+' / '+number(row.failedCalls),
      money([row.estimatedCost]),coverage(row.estimateCount),money([row.cost]),coverage(row.billedCount),
      number(row.unestimatedRuns)+' / '+number(row.unbilledRuns)]
  })
  table(root,'交付结果与未交付原因',['结果 / 主因','轮数','调用 / 异常','已知估价','估价覆盖','已对账实扣','对账覆盖','缺估价 / 未对账轮数'],rows)
  element('p',root,'每轮按首次登记时间统计，未交付只记一个主因，含需要澄清的任务。费用包含整轮调用，模型异常计在对应轮次内。')
  element('p',root,'覆盖按已知笔数 / 全部调用计算。任一笔金额未知即记为该轮不全。横线表示无已知金额或无调用。')
}
