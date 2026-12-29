/** sh scripts/test-image-runtime.sh --agent-control。临时 PostgreSQL 和本地模拟模型，禁止真实调用。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import { memoryStore,digest } from '../../apps/gateway/memory-store.ts'
import { createRun,closeRun,readReceipt,recoveryWorker,UnverifiedTask } from '../../apps/gateway/agent-recovery.ts'
import { chatService,type Turn } from '../../apps/gateway/chat-service.ts'
import { runCenter } from '../../apps/gateway/work-center.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { isTimeline,type CenterQuery } from '../../packages/contracts/work-center.ts'
import { lessonOptions } from '../../packages/contracts/work-records.ts'
import { RunStage } from '../../packages/contracts/agent-recovery.ts'
import { agentStepCodes } from '../../packages/contracts/agent-settings.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { pausedChat,type RunControl,type ControlCommand } from '../../packages/contracts/run-control.ts'
import type { ChatProgress } from '../../packages/contracts/chat-progress.ts'

assert.ok(process.argv.includes('--isolated') && process.argv.includes('--agent-control'))
const a=createStore(10),b=createStore(20)
async function account(store:Store) {
  const binding=await store.current()
  assert.ok(binding)
  await store.transaction(binding,async db=>{
    const {rows:[row]}=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(row.ok,true)
  })
  return {store,binding,center:(query:CenterQuery)=>store.transaction(binding,db=>runCenter(db,binding,randomUUID(),query))}
}
type Account=Awaited<ReturnType<typeof account>>
type Scenario='deliver'|'cancel'|'cancelSending'|'expired'|'changed'|'handoff'|'withdrawn'|'withdrawnAtDelivery'
const style=lessonOptions[1]
const answer='青禾书社读书会。12人到室内会场签到，下雨仍在室内举办。'
const question='请自主规划青禾书社的新书分享会方案，参与人数12人，先确定适合的场地，再根据场地设计签到流程，最后列出下雨时的应急措施。'
const envelope=(content:unknown)=>Response.json({
  choices:[{message:{role:'assistant',content:JSON.stringify(content)},finish_reason:'stop'}],
  usage:{prompt_tokens:20,completion_tokens:12},
})
async function exercise({store,binding,center}:Account,other:Account,mode:Scenario) {
  const marker=randomUUID(),sessionId=randomUUID(),eventId=randomUUID()
  const input={sessionId,eventId,text:question}
  const turn:Turn={binding,eventKey:digest('chat',sessionId,eventId),sessionKey:digest('chat',sessionId),
    text:input.text,refs:[],recoveryVersion:3,omitHistory:true,source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  const read=()=>store.transaction(binding,db=>readReceipt(db,binding,marker))
  const row=async()=>{
    const result=await center({kind:'timeline',cursor:null,monitor:true})
    assert.ok(isTimeline(result))
    for(const privateText of [marker,turn.eventKey,question,style]) assert.ok(!JSON.stringify(result).includes(privateText))
    return result.list[0]
  }
  const command=({id,versionNo}:RunControl,actionCode:ControlCommand['actionCode'],amendment?:string)=>
    ({kind:'control' as const,id,versionNo,actionCode,amendment})
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const afterDraft=mode==='handoff'||mode==='withdrawn'
  const roles:string[]=[],materials:unknown[]=[]
  const service=chatService(store,'synthetic-only',imageApi(store,()=>assert.fail('禁止生图')),async(_,init)=>{
    const arg=JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if(arg.limit) {
      roles.push('plan')
      return envelope({groups:[[1,2,3],[4],[5]],after:[[],['T1'],['T1']]})
    }
    if(arg.id) {
      roles.push('draft'+arg.id)
      if(arg.id===1 && !afterDraft && mode!=='withdrawnAtDelivery') {
        started.resolve()
        await release.promise
      }
      return envelope({answer:'第'+arg.id+'组草稿'})
    }
    materials.push(arg.amendment)
    if(arg.parts) {
      roles.push('merge')
      assert.deepEqual(arg.parts,['第1组草稿','第2组草稿','第3组草稿'])
      return envelope({answer})
    }
    roles.push('review')
    return envelope({decision:'pass',...Object.fromEntries(arg.numbered.map(([i]:[number])=>['c'+i,'ok'])),answer:''})
  })
  const worker=(source:(m:string)=>Promise<typeof input|null> = async m=>m===marker?input:null)=>{
    const w=recoveryWorker(store,service.respond,source)
    w.close()
    return w
  }
  const progress:ChatProgress[]=[]
  const original=worker(async m=>{
    if(m!==marker || mode==='withdrawnAtDelivery' && roles.at(-1)==='review') return null
    // 首稿落库后，下一批登记前，模拟旧进程仍在等待原消息回读。
    if(afterDraft && progress.some(e=>e.kindCode===50 && e.operationCode===310 && e.phaseCode===20)) {
      if(mode==='withdrawn') return null
      started.resolve()
      await release.promise
    }
    return input
  })
  const running=original.run(turn,e=>progress.push(e))
  if(mode==='withdrawn'||mode==='withdrawnAtDelivery') {
    if(mode==='withdrawn') await assert.rejects(running,UnverifiedTask)
    else await assert.rejects(running,/最终答复尚未核实/u)
    const stopped=await row()
    assert.equal(stopped.stageCode,RunStage.Invalidated)
    assert.equal(stopped.calls.length,mode==='withdrawn'?2:6)
    if(mode==='withdrawn') assert.equal(stopped.steps.filter(s=>s.kind===agentStepCodes.stale).length,1)
    assert.notEqual((await read())?.reply,answer)
    assert.equal(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)),false)
    console.log('PASS 原消息撤销后本人旧稿不可交付',mode)
    return
  }
  await Promise.race([started.promise,running.then(()=>assert.fail('分工前意外结束'))])
  const state=(await row()).monitor?.control
  assert.ok(state?.canPause)
  const hold=command(state,10)
  await assert.rejects(other.center(hold),{code:40401})
  const outcomes=await Promise.allSettled([center(hold),center(hold)])
  assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1)
  const waiting=(await row()).monitor?.control
  if(mode==='handoff') {
    assert.equal(waiting?.stateCode,30)
    assert.deepEqual(roles,['plan','draft1'])
    await center(command(waiting,20))
    await worker().tick()
    const before=await row()
    assert.equal(before.stageCode,RunStage.WaitingDelivery)
    assert.equal((await read())?.reply,answer)
    release.resolve()
    await assert.rejects(running,UnverifiedTask)
    assert.deepEqual(await row(),before)
    assert.equal((await read())?.reply,answer)
    assert.deepEqual(roles,['plan','draft1','draft2','draft3','merge','review'])
    assert.equal(before.calls.length,6)
    assert.ok(before.calls.every(c=>c.status===20))
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
    assert.equal((await row()).stageCode,RunStage.Delivered)
    console.log('PASS 暂停接管后迟到的旧执行者无法取消新结果，六步均只计量一次')
    return
  }
  assert.equal(waiting?.stateCode,20)
  await assert.rejects(center(command(waiting,20)),{code:40902})
  if(mode==='cancelSending') {
    await center(command(waiting,30))
    original.cancel(marker)
    release.resolve()
    await assert.rejects(running)
    await worker().tick()
    assert.equal((await row()).stageCode,RunStage.Cancelled)
    assert.deepEqual((await read())?.progress.at(-1),{kindCode:50,operationCode:310,phaseCode:30})
    assert.deepEqual(roles,['plan','draft1'])
    return
  }
  release.resolve()
  assert.equal(await running,pausedChat)
  const frozen=await row(),control=frozen.monitor?.control
  assert.equal(control?.stateCode,30)
  assert.deepEqual(frozen.monitor?.groups.map(g=>g.phaseCode),[20,null,null])
  assert.deepEqual((await read())?.progress,progress)
  await Promise.all([worker().tick(),worker().tick()])
  assert.deepEqual(roles,['plan','draft1'])
  await assert.rejects(other.center(command(control,20)),{code:40401})
  await assert.rejects(center(command(control,20,'人数改成18人，预算不变')),{code:40902})
  if(mode==='cancel') {
    await center(command(control,30))
    await assert.rejects(center(command(control,20)),{code:40902})
    await worker().tick()
    assert.equal((await row()).stageCode,RunStage.Cancelled)
  } else if(mode==='expired') {
    await store.transaction(binding,db=>db.query(`UPDATE app.agent_run SET recover_until=clock_timestamp()-interval '2 seconds'
      WHERE employee_id=$1 AND marker=$2`,[binding.employeeId,marker]))
    await assert.rejects(center(command(control,20)),{code:40902})
    await worker().tick()
    assert.equal((await row()).stageCode,RunStage.Expired)
  } else {
    const amendment=mode==='deliver' && control.canAmend?style:undefined
    const go=command(control,20,amendment)
    const claims=await Promise.allSettled([center(go),center(go)])
    assert.equal(claims.filter(v=>v.status==='fulfilled').length,1)
    if(mode==='deliver') {
      // 在原任务释放、领取器尚未接管时暂停。不依赖上次进程的控制器或计时器。
      const queued=(await row()).monitor?.control
      assert.ok(queued?.canPause)
      await center(command(queued,10))
      await worker().tick()
      const held=(await row()).monitor?.control
      assert.equal(held?.stateCode,30)
      assert.deepEqual(roles,['plan','draft1'])
      await assert.rejects(center(go),{code:40902})
      await center(command(held,20))
    }
    if(mode==='changed') input.text='原消息已被撤回'
    await Promise.all([worker().tick(),worker().tick()])
    if(mode==='deliver') {
      assert.deepEqual(roles,['plan','draft1','draft2','draft3','merge','review'])
      assert.deepEqual(materials,[amendment,amendment])
      assert.equal((await read())?.reply,answer)
      assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
      const result=await row()
      assert.equal(result.stageCode,RunStage.Delivered)
      assert.equal(result.monitor?.control,null)
      assert.equal(result.calls.length,6)
      assert.ok(result.calls.every(c=>c.status===20))
      console.log('PASS 冷恢复后仅执行后续分工，合稿终审均核对修改指令',!!amendment)
    } else assert.equal((await row()).stageCode,RunStage.Invalidated)
  }
  if(mode!=='deliver') assert.deepEqual(roles,['plan','draft1'])
  assert.equal((await row()).monitor?.control,null)
  await store.transaction(binding,async db=>{
    assert.equal((await db.query('SELECT 1 FROM app.image_task')).rowCount,0)
  })
}

const clarifyCases={
  470:{given:'，预算5432.10人民币',supplement:'，参与人数30人。',answer:{people:30}},
  480:{given:'，30个人',supplement:'，总预算5432.10元。',answer:{amount:'5432.10'}},
  490:{given:'',supplement:'，参与人数30人，总预算5432.10元。',answer:{amount:'5432.10',people:30}},
} as const
async function clarify({store,binding,center}:Account,other:Account,code:keyof typeof clarifyCases|'complete',changed=false) {
  const scenario=code==='complete'?{given:'，人数30人，预算5432.10元',supplement:'',answer:null}:clarifyCases[code]
  const original='帮我做一个公司团建方案'+scenario.given
  const marker=randomUUID(),sessionId=randomUUID(),eventId=randomUUID()
  const input={sessionId,eventId,text:original}
  const turn:Turn={binding,eventKey:digest('chat',sessionId,eventId),sessionKey:digest('chat',sessionId),
    text:input.text,refs:[],recoveryVersion:3,omitHistory:true,source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  const read=()=>store.transaction(binding,db=>readReceipt(db,binding,marker))
  const row=async()=>{
    const result=await center({kind:'timeline',cursor:null,monitor:true})
    assert.ok(isTimeline(result))
    for(const privateText of [marker,turn.eventKey,original,style,'5432.10']) assert.ok(!JSON.stringify(result).includes(privateText))
    return result.list[0]
  }
  let calls=0
  const draft='团建按30人组织，总预算5432.10元。先集合分组，再开展室内协作游戏，最后复盘。'
  const service=chatService(store,'synthetic-only',imageApi(store,()=>assert.fail('禁止生图')),async(_,init)=>{
    calls++
    const arg=JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if(calls===1) {
      assert.equal(arg.question,original+scenario.supplement)
      return envelope({mode:'single',answer:draft})
    }
    return envelope({decision:'pass',...Object.fromEntries(arg.numbered.map(([i]:[number])=>['c'+i,'ok'])),answer:''})
  })
  const restart=()=>{
    const w=recoveryWorker(store,service.respond,async m=>m===marker?input:null)
    w.close()
    return w
  }
  if(!scenario.answer) {
    assert.equal(await restart().run(turn),draft)
    assert.equal((await read())?.reply,draft)
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
    assert.equal((await row()).stageCode,RunStage.Delivered)
    assert.equal(calls,2)
    console.log('PASS 人数和总预算齐全时直接交付，原文未经补写')
    return
  }
  assert.equal(await restart().run(turn),pausedChat)
  await restart().tick()
  const state=(await row()).monitor?.control
  assert.ok(state)
  assert.equal(state.waitCode,code)
  assert.equal(calls,0)
  const cmd={kind:'control',id:state.id,versionNo:state.versionNo,actionCode:20} as const
  await assert.rejects(center(cmd),{code:Reason.InvalidField})
  // 不能补错字段，也不能在补交时改写原消息已有的人数或金额。
  for(const candidate of Object.values(clarifyCases)) if(candidate!==scenario)
    await assert.rejects(center({...cmd,answer:candidate.answer}),{code:Reason.InvalidField})
  await assert.rejects(center({...cmd,answer:{amount:'0.012',people:30}}),{code:Reason.InvalidField})
  const go={...cmd,answer:scenario.answer}
  await assert.rejects(other.center(go),{code:Reason.NotFound})
  assert.deepEqual((await row()).monitor?.control,state)
  assert.equal((await Promise.allSettled([center(go),center(go)])).filter(r=>r.status==='fulfilled').length,1)
  assert.equal((await row()).monitor?.control?.stateCode,10)
  if(changed) input.text+='，新要求'
  await Promise.all([restart().tick(),restart().tick()])
  assert.equal(calls,changed?0:2)
  if(changed) assert.equal((await row()).stageCode,RunStage.Invalidated)
  else {
    assert.equal((await read())?.reply,draft)
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
    const result=await row()
    assert.equal(result.stageCode,RunStage.Delivered)
    assert.equal(result.monitor?.control,null)
    assert.deepEqual(result.calls.map(c=>c.status),[20,20])
    await assert.rejects(center(go),{code:Reason.StaleVersion})
    await restart().tick()
    assert.equal(calls,2)
  }
  console.log('PASS 同一任务补齐、并发提交、字段隔离、原文校验与交付防重',code,'修改原文',changed)
}

try {
  const [one,two]=await Promise.all([account(a),account(b)])
  await clarify(one,two,'complete')
  await clarify(one,two,490)
  await clarify(two,one,490,true)
  await clarify(one,two,470)
  await clarify(two,one,480)
  await clarify(two,one,470,true)
  await clarify(one,two,480,true)
  await exercise(one,two,'deliver')
  await exercise(two,one,'cancel')
  await exercise(one,two,'cancelSending')
  await exercise(one,two,'expired')
  await exercise(two,one,'changed')
  await exercise(two,one,'withdrawn')
  await exercise(one,two,'withdrawnAtDelivery')
  await exercise(two,one,'handoff')
  console.log('PASS 员工交叉拒绝、并发暂停和继续仅生效一次、过期、取消、原文改动后均无新请求')
} finally {await Promise.all([a.close(),b.close()])}
