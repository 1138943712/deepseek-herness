import { readFileSync } from 'node:fs'
import { request as send, type ServerResponse } from 'node:http'
import { RecoveryStatus, RunStage, type RecoveryData } from '../../packages/contracts/agent-recovery.ts'
import { detachedPath, isVerifiedTurn, sourceIdentifier, type DetachedTurn, type VerifiedTurn, type InlineReceipt } from '../../packages/contracts/agent-source.ts'
import { progressText } from '../../packages/contracts/chat-progress.ts'
import { pauseRequested } from '../../packages/contracts/run-control.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { fields } from '../../packages/contracts/memory.ts'
import { closeRun, recoverReceipt } from './agent-recovery.ts'
import { reply } from './http.ts'
import { digest } from './memory-store.ts'
import { Rejected, type Binding, type Store } from './store.ts'

/** 仅向本人工作区读取经原消息校验的坐标及已保存答复，不接收浏览器指定的恢复票据。 */
async function readDetached(sessionId:string,before?:number):Promise<VerifiedTurn[]> {
  const token=readFileSync('/run/secrets/memory_token','utf8').trim()
  const body=JSON.stringify({sessionId,before})
  const raw=await new Promise<string>((resolve,reject)=>{
    const req=send({socketPath:'/run/relay/agent.sock',method:'POST',path:detachedPath,
      agent:false,signal:AbortSignal.timeout(3000),headers:{Authorization:'Bearer '+token,
        'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},res=>{
      const chunks:Buffer[]=[]
      let bytes=0
      res.once('error',reject)
      res.on('data',(part:Buffer)=>{
        if ((bytes+=part.length)>8*1024*1024) res.destroy(new Error('恢复记录超限'))
        else chunks.push(part)
      })
      res.once('end',()=>res.statusCode===200 ? resolve(Buffer.concat(chunks).toString()) : reject(new Rejected(Reason.Unavailable)))
    })
    req.once('error',reject)
    req.end(body)
  })
  const value:unknown=JSON.parse(raw)
  if(!fields(value,['code','data','message']) || value.code!==200 || typeof value.message!=='string' || !value.message.trim()
    || !Array.isArray(value.data) || value.data.length>20 || !value.data.every(isVerifiedTurn)) throw new Rejected(Reason.Unavailable)
  return value.data
}

export function inlineReceipt(item:DetachedTurn,data:RecoveryData):InlineReceipt {
  const waiting=data.statusCode===RecoveryStatus.Working
  const label=waiting?(pauseRequested(data.progress)?'等待暂停或继续，请到任务中心查看。':'正在恢复原任务…'):
    data.statusCode===RecoveryStatus.Completed?'已恢复原任务':'任务已停止'
  const lines=[label,...data.progress.map(progressText)]
  if(data.reply) lines.push('',data.reply)
  return {eventId:item.eventId,turn:item.turn,waiting,text:lines.join('\n')}
}

/** GET /api/v1/agent-receipts?sessionId=... 只读查询，不延长登录，不触发补发或计费。 */
export async function readAgentReceipts(res:ServerResponse,url:URL,session:Binding & {valid():Promise<boolean>},store:Store) {
  return reply(res,await originalReceipts(url,session,store),'已核对原会话')
}

/** POST /api/v1/agent-receipts/stop。只接受消息坐标，凭据和来源摘要仍由本人工作区提供。 */
export async function stopAgentReceipt(input:unknown,session:Binding & {valid():Promise<boolean>},
  store:Pick<Store,'transaction'>,cancel:(marker:string)=>void,detached=readDetached) {
  if(!fields(input,['sessionId','eventId','turn']) || !sourceIdentifier(input.sessionId) ||
    !sourceIdentifier(input.eventId) || typeof input.turn!=='number' || !Number.isSafeInteger(input.turn) ||
    input.turn<1 || input.turn>=Number.MAX_SAFE_INTEGER) throw new Rejected(Reason.InvalidField)
  const {sessionId,eventId,turn}=input
  if(!await session.valid()) throw new Rejected()
  const matches=(await detached(sessionId,turn+1)).filter(row=>row.turn===turn && row.eventId===eventId)
  if(!await session.valid()) throw new Rejected()
  if(matches.length!==1 || matches[0].saved) throw new Rejected(Reason.NotFound)
  const {marker,inputHash}=matches[0]
  const stopped=await store.transaction(session,async db=>{
    const result=await db.query<{stage_code:number}>(`SELECT stage_code FROM app.agent_run
      WHERE employee_id=$1 AND auth_version=$2 AND marker=$3 AND event_key=$4 AND input_hash=$5 FOR UPDATE`,
      [session.employeeId,session.version,marker,digest('chat',sessionId,eventId),inputHash])
    if(result.rowCount!==1) throw new Rejected(Reason.NotFound)
    const stage=result.rows[0].stage_code
    if(stage===RunStage.Cancelled) return false
    if(stage!==RunStage.Ready && stage!==RunStage.Sending) throw new Rejected(Reason.NotFound)
    // 取锁前可能经历会话失效或任务完成。禁止取消已进入交付的结果。
    if(!await session.valid()) throw new Rejected()
    if(!await closeRun(db,session,marker,RunStage.Cancelled)) throw new Rejected(Reason.NotFound)
    return true
  })
  // 提交后才中止进程中的调用。回滚时保留原任务，不产生错误的停止回执。
  if(stopped) cancel(marker)
}

export async function originalReceipts(url:URL,session:Binding & {valid():Promise<boolean>},store:Pick<Store,'transaction'>,
  detached=readDetached, receipt=recoverReceipt):Promise<InlineReceipt[]> {
  const sessionId=url.searchParams.get('sessionId')
  const cursor=url.searchParams.get('before')
  if(url.searchParams.size!==(cursor===null?1:2) || !sourceIdentifier(sessionId)
    || cursor!==null && (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) throw new Rejected(Reason.InvalidField)
  if(!await session.valid()) throw new Rejected()
  const references=await detached(sessionId,cursor===null?undefined:Number(cursor))
  if(!await session.valid()) throw new Rejected()
  const items:InlineReceipt[]=[]
  const visible:{item:VerifiedTurn;saved?:RecoveryData}[]=[]
  if(references.length) await store.transaction(session,async db=>{
    for(const item of references) {
      const match=await db.query<{stage_code:number}>(`SELECT stage_code FROM app.agent_run WHERE employee_id=$1 AND auth_version=$2 AND marker=$3 AND event_key=$4
        AND input_hash=$5`,[session.employeeId,session.version,item.marker,digest('chat',sessionId,item.eventId),item.inputHash])
      if(match.rowCount===1) visible.push({item,saved:item.saved && match.rows[0].stage_code===RunStage.Delivered ? item.saved : undefined})
    }
  })
  for (const {item,saved} of visible) {
    // 工作区已落盘且已确认交付的答复可直接展示；暂存答复在事务外复核来源。
    const data=saved??await receipt(store,session,item.marker)
    if(data) items.push(inlineReceipt(item,data))
  }
  if(!await session.valid()) throw new Rejected()
  return items
}

/** 只处理原工作区进程已丢失的答复。会话与消息由固定版本的 Harness 渲染标记定位。 */
export function mountAgentDisplay(doc:Document,session:AbortSignal,
  request:(path:string,init?:RequestInit)=>Promise<unknown>,valid:(value:unknown)=>value is InlineReceipt) {
  const win=doc.defaultView
  if(!win || session.aborted) return
  const local=new AbortController()
  const signal=AbortSignal.any([local.signal,session])
  let timer:number|undefined,queued=false,refresh=false,epoch=0,active='',failures=0,attempts=0,missing=0
  let before:number|undefined,loading=false
  let lastChecked:Date|undefined,paused=false
  const answers=new Map<string,InlineReceipt>()
  const views=new Map<HTMLElement,HTMLElement>()
  const snapshots=new WeakMap<HTMLElement,string>()
  const toggles=new Map<HTMLElement,{button:HTMLButtonElement;text:string}>()
  const stopping=new Set<string>()
  const uncertain=new Set<string>()
  const notice=doc.createElement('aside')
  const noticeText=doc.createElement('span')
  const checkedTime=doc.createElement('time')
  const recheck=doc.createElement('button')
  notice.dataset.agentCheck=''
  notice.setAttribute('role','status')
  notice.style.cssText='margin:10px 0;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font:inherit'
  recheck.type='button'
  recheck.textContent='重新查询'
  recheck.style.cssText='padding:6px 12px;min-height:40px;cursor:pointer;font:inherit;color:inherit;border:1px solid currentColor;border-radius:8px;background:none'
  notice.append(noticeText,checkedTime,recheck)
  recheck.onclick=event=>{
    event.stopPropagation()
    if(!paused || loading || signal.aborted || !notice.isConnected) return
    const owner=notice.closest<HTMLElement>('[data-conversation-session]')
    if(!active || owner?.dataset.conversationSession!==active) return
    window.clearTimeout(timer)
    attempts=failures=0
    void update(epoch)
  }
  function showCheckState() {
    if(!active || !paused && !failures) { notice.remove();return }
    const target=views.values().next().value ?? Array.from(doc.querySelectorAll<HTMLElement>('[data-conversation-session]'))
      .find(node=>node.dataset.conversationSession===active && !node.closest('[data-sidebar-chat],[hidden]') && node.getClientRects().length)
    if(!target) { notice.remove();return }
    const message=(paused?'自动查询已暂停。':'暂时无法更新，正在重新连接。')+
      (lastChecked?'上次查询成功于':'尚未取得任务状态。')
    if(noticeText.textContent!==message) noticeText.textContent=message
    checkedTime.toggleAttribute('hidden',!lastChecked)
    if(lastChecked && checkedTime.dateTime!==lastChecked.toISOString()) {
      checkedTime.dateTime=lastChecked.toISOString()
      checkedTime.textContent=lastChecked.toLocaleString()
    }
    recheck.toggleAttribute('hidden',!paused)
    recheck.disabled=loading
    if(notice.parentNode!==target) target.append(notice)
  }
  function noAccess(error:unknown) {
    if(!error || typeof error!=='object') return false
    return ('status' in error && (error.status===401 || error.status===403)) ||
      ('code' in error && (error.code===40101 || error.code===40301))
  }
  // 宿主只保留渲染后的文本。仅从执行记录识别固定角色，同一角色多次参与也只列一次。
  function participants(text:string) {
    const roles=new Set<string>()
    for(const match of text.matchAll(/【(协作调度|数据分析|清单核查|报表整理|独立复核|方案起草|风险评估|综合答复|任务研判|答案校验)】/gu))
      roles.add(match[1])
    return roles.size?' · '+[...roles].join('、'):''
  }
  // 不移动宿主元素，避免破坏上游的流式渲染和选区。
  function fold(area?:HTMLElement) {
    for(const [log,{button,text}] of toggles) {
      if(area?.contains(log) && button.previousElementSibling===log && log.textContent===text) continue
      log.hidden=false
      button.remove()
      toggles.delete(log)
    }
    if(!area) return
    for(const log of area.querySelectorAll<HTMLElement>('[data-chat-flow-kind="assistant-step"] blockquote')) {
      if(toggles.has(log)) continue
      const text=log.textContent??''
      if(!/^执行记录[\s\S]*执行记录结束$/u.test(text.trim())) continue
      const roles=participants(text)
      const button=doc.createElement('button')
      button.type='button'
      button.style.cssText='cursor:pointer;font:inherit;color:inherit;padding:6px 10px;border:1px solid currentColor;border-radius:8px;background:none'
      if(roles) button.style.cssText+=';max-width:100%;white-space:normal;overflow-wrap:anywhere;text-align:left;min-height:40px'
      function toggle(expanded:boolean) {
        log.hidden=!expanded
        button.setAttribute('aria-expanded',String(expanded))
        button.textContent=expanded?'收起执行记录':'查看执行记录'+roles
      }
      button.onclick=()=>toggle(!!log.hidden)
      toggle(false)
      log.after(button)
      toggles.set(log,{button,text})
    }
  }
  function clearViews() {
    for(const view of views.values()) view.remove()
    views.clear()
  }
  function clearPrivateState() {
    window.clearTimeout(timer)
    lastChecked=undefined
    before=undefined
    paused=false
    failures=0
    answers.clear()
    uncertain.clear()
    clearViews()
    notice.remove()
  }
  async function stop(node:HTMLElement,row:InlineReceipt,id:string) {
    const sessionId=active
    const {eventId,turn}=row
    if(signal.aborted || stopping.has(id) || !node.isConnected || !answers.get(eventId)?.waiting ||
      node.closest<HTMLElement>('[data-conversation-session]')?.dataset.conversationSession!==sessionId ||
      node.dataset.chatNodeKey!=='13:input-message'+eventId || node.dataset.chatTurn!==String(turn)) return
    stopping.add(id)
    uncertain.delete(id)
    render()
    let confirmed=false
    try {
      const data=await request('agent-receipts/stop',{signal,method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({sessionId,eventId,turn})})
      confirmed=data===null
    } catch(error) {
      if(!signal.aborted && active===sessionId && noAccess(error)) {
        clearPrivateState()
        ++epoch
        loading=false
        return
      }
      // 写入结果不明时只查原记录，不自动重发停止请求。
    } finally {
      stopping.delete(id)
    }
    if(signal.aborted || active!==sessionId) return
    const current=answers.get(eventId)
    if(current?.waiting && current.turn===turn) {
      if(confirmed) answers.set(eventId,{eventId,turn,waiting:false,text:'本轮任务已停止。'})
      else uncertain.add(id)
    }
    sync(true)
  }
  function render() {
    const mounted=new Set<HTMLElement>()
    for (const node of doc.querySelectorAll<HTMLElement>('[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"]')) {
      if(node.closest<HTMLElement>('[data-conversation-session]')?.dataset.conversationSession!==active) continue
      // 宿主 conversationContextKey 以定义名长度、定义名和原消息 ID 组合。
      const key=node.dataset.chatNodeKey??''
      if(!key.startsWith('13:input-message')) continue
      const row=answers.get(key.slice('13:input-message'.length))
      if(!row || node.dataset.chatTurn!==String(row.turn)) continue
      const view=views.get(node)??doc.createElement('section')
      if(!views.has(node)) {
        view.dataset.agentReceipt=''
        view.setAttribute('role','status')
        view.style.cssText='margin:12px 0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7;text-align:left'
        views.set(node,view)
      }
      const id=JSON.stringify([active,row.eventId,row.turn])
      const pending=stopping.has(id)
      if(!row.waiting) uncertain.delete(id)
      const snapshot=JSON.stringify([id,row.waiting,row.text,pending,uncertain.has(id)])
      if(snapshots.get(view)!==snapshot) {
        snapshots.set(view,snapshot)
        const end=row.text.indexOf('\n\n')
        const lines=row.text.slice(0,end).split('\n')
        if(!row.waiting && end>0 && lines.length>1 && lines[0]==='已恢复原任务') {
          const log=doc.createElement('details')
          const summary=doc.createElement('summary')
          summary.textContent='已恢复原任务 · 执行记录'+participants(lines.join('\n'))
          summary.style.cursor='pointer'
          log.append(summary,lines.slice(1).join('\n'))
          view.replaceChildren(log,row.text.slice(end+2))
        } else view.textContent=row.text
        if(row.waiting) {
          const button=doc.createElement('button')
          button.type='button'
          button.disabled=pending
          button.textContent=pending?'正在停止…':'停止任务'
          button.style.cssText='display:block;margin-top:8px;padding:7px 12px;min-height:40px;cursor:pointer;font:inherit;color:inherit;border:1px solid currentColor;border-radius:8px;background:none'
          button.onclick=event=>{event.stopPropagation();void stop(node,row,id)}
          if(uncertain.has(id)) view.append('\n停止请求未确认，请核对原任务状态。')
          view.append(button)
        }
      }
      if(view.parentNode!==node) node.append(view)
      mounted.add(node)
    }
    for(const [node,view] of views) if(!mounted.has(node)) { view.remove();views.delete(node) }
    showCheckState()
  }

  async function update(version:number,older=false) {
    if(signal.aborted || version!==epoch || !active || loading) return
    loading=true
    showCheckState()
    try {
      const cursor=older && before ? '&before='+before : ''
      const value=await request('agent-receipts?sessionId='+encodeURIComponent(active)+cursor,{signal})
      if(signal.aborted || version!==epoch) return
      if(!Array.isArray(value) || value.length>20 || !value.every(valid)) throw Error('原会话状态无效')
      if(older && before && value.some(item=>item.turn>=before!)) throw Error('原会话分页无效')
      failures=0
      paused=false
      lastChecked=new Date()
      if(!older) answers.clear()
      before=value.length===20?Math.min(...value.map(item=>item.turn)):undefined
      for(const row of value) answers.set(row.eventId,row)
      render()
      if(before) window.requestAnimationFrame(()=>sync())
      // 断流提示可能略早于 turn/end，给宿主释放活动标记留出短暂时间。
      if(!Array.from(answers.values()).some(row=>row.waiting)) {
        if(missing<=0) return
        missing--
      }
    } catch(error) {
      if (signal.aborted || version!==epoch) return
      if(noAccess(error) || error && typeof error==='object' && 'status' in error && error.status===404) {
        clearPrivateState()
        return
      }
      if(++failures>=3) { paused=true;return }
      paused=false
    } finally {
      if(version===epoch) {loading=false;showCheckState()}
    }
    window.clearTimeout(timer)
    if (++attempts<90) timer=window.setTimeout(()=>void update(version,older && failures>0),attempts<15?1800:10000)
    else {paused=true;showCheckState()}
  }
  function sync(force=false,justInterrupted=false) {
    if(signal.aborted) return
    const area=Array.from(doc.querySelectorAll<HTMLElement>('[data-conversation-session]'))
      .find(node=>!node.closest('[data-sidebar-chat],[hidden]') && node.getClientRects().length)
    fold(area)
    const selected=area?.dataset.conversationSession??''
    if(selected!==active || force) {
      window.clearTimeout(timer)
      if(selected!==active) { clearPrivateState();active=selected }
      before=undefined
      loading=false
      attempts=failures=0
      missing=justInterrupted?2:0
      const version=++epoch
      if(active) timer=window.setTimeout(()=>void update(version),250)
    } else if(before && !loading && !paused && !failures && area && Array.from(area.querySelectorAll<HTMLElement>('[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"]'))
      .some(row=>Number(row.dataset.chatTurn)<before!)) {
      void update(epoch,true)
    }
    if(answers.size) render()
  }
  const observer=new MutationObserver(changes=>{
    // 宿主可能新增元素，也可能就地更新串流文本。只响应助手的中断提示。
    refresh ||= changes.some(change=>{
      const parent=change.target instanceof win.Element?change.target:change.target.parentElement
      if(parent?.closest('[data-agent-receipt]')) return false
      const selector='[data-chat-flow-kind="assistant-step"]'
      const tip=/无法核实本轮对话结果|本轮已请求暂停/u
      if(parent?.closest(selector) && tip.test(parent.textContent??'')) return true
      return Array.from(change.addedNodes).some(node=>node instanceof win.Element
        && (node.matches(selector) || node.querySelector(selector)) && tip.test(node.textContent??''))
    })
    if(queued) return
    queued=true
    win.requestAnimationFrame(()=>{queued=false;sync(refresh,refresh);refresh=false})
  })
  observer.observe(doc.documentElement,{childList:true,characterData:true,subtree:true,attributes:true,
    attributeFilter:['data-conversation-session','data-chat-node-key','data-chat-turn','hidden']})
  win.addEventListener('pagehide',()=>local.abort(),{once:true,signal})
  doc.addEventListener('visibilitychange',()=>{if(!doc.hidden) sync(true)},{signal})
  signal.addEventListener('abort',()=>{epoch++;observer.disconnect();fold();clearPrivateState()},{once:true})
  sync()
}
