/** 在新建、无外网的 PostgreSQL 中跑完整版本链。禁止连接已部署数据库。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createStore, type Store, type Binding } from '../../apps/gateway/store.ts'
import { memoryStore, digest } from '../../apps/gateway/memory-store.ts'
import { createRun, closeRun, recoveryWorker, readReceipt } from '../../apps/gateway/agent-recovery.ts'
import { chatService, type Turn } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { runCenter } from '../../apps/gateway/work-center.ts'
import { isTimeline, type CenterQuery } from '../../packages/contracts/work-center.ts'
import { RunStage } from '../../packages/contracts/agent-recovery.ts'
import { isWork, isLesson, isWorkPage, lessonOptions } from '../../packages/contracts/work-records.ts'
import { autoBriefRoute } from '../../apps/gateway/team-route.ts'

assert.ok(process.argv.includes('--isolated') && process.argv.includes('--agent-six'))
const a=createStore(10),b=createStore(20)
async function account(store:Store) {
  const binding=await store.current()
  assert.ok(binding)
  await store.transaction(binding,async db=>{
    assert.equal((await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AS ok")).rows[0].ok,true)
  })
  return {store,binding,center:(query:CenterQuery)=>store.transaction(binding,db=>runCenter(db,binding,randomUUID(),query))}
}

const sessionId=randomUUID()
const question='请制定松风书社交流活动计划，参与人数20人，换场至少10分钟。'
let calls=0
async function ask(owner:{store:Store;binding:Binding},text:string,options:{restart?:boolean;session?:string;last?:string;style?:string}={}) {
  const {binding,store}=owner
  const marker=randomUUID()
  const input={sessionId:options.session??sessionId,eventId:randomUUID(),text}
  const turn:Turn={binding,eventKey:digest('chat',input.sessionId,input.eventId),sessionKey:digest('chat',input.sessionId),
    text,refs:[],recoveryVersion:3,omitHistory:true,source:{sessionId:input.sessionId,sourceMessageId:input.eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  const sent:Record<string,unknown>[]=[]
  const service=chatService(store,'synthetic-key',imageApi(store,()=>assert.fail('禁止触发生图')),async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.doesNotMatch(String(init?.body),/续作项目|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/u)
    assert.equal(body.tools,undefined)
    const data=JSON.parse(body.messages[1].content)
    sent.push(data)
    ++calls
    const payload=data.numbered?{decision:'pass',...Object.fromEntries(data.numbered.map(([i]:[number])=>['c'+i,'ok'])),answer:''}:
      {mode:'single',answer:'松风书社组织交流，安排签到和换场。本轮方案为'+data.question}
    return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(payload)},finish_reason:'stop'}],
      usage:{prompt_tokens:30,completion_tokens:24}})
  })
  const worker=recoveryWorker(store,service.respond,async(id,prior)=>id===marker && !prior?input:null)
  worker.close()
  const progress:unknown[]=[]
  if(options.restart) {
    await store.transaction(binding,db=>db.query("UPDATE app.agent_run SET lease_until=now()-interval '5 seconds' WHERE employee_id=$1 AND event_key=$2",
      [binding.employeeId,turn.eventKey]))
    await worker.tick()
  } else await worker.run(turn,e=>progress.push(e))
  for(const data of sent) {
    assert.equal(data.previousDraft,options.last)
    assert.deepEqual(data.styles,options.style?[options.style]:undefined)
  }
  const receipt=await store.transaction(binding,db=>readReceipt(db,binding,marker))
  assert.ok(receipt?.reply)
  if(!options.restart) assert.deepEqual(progress,receipt.progress)
  if(turn.project?.restore) assert.deepEqual(progress,[{kindCode:50,operationCode:380,phaseCode:20}])
  const hidden=await store.transaction(binding,db=>db.query('SELECT id FROM app.agent_work WHERE employee_id=$1 AND event_key=$2',
    [binding.employeeId,turn.eventKey]))
  assert.equal(hidden.rowCount,0)
  assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
  return receipt.reply
}

try {
  const [one,two]=await Promise.all([account(a),account(b)])
  assert.equal(autoBriefRoute(question),'assess')
  const original=await ask(one,question)
  assert.match(original,/20人/u)
  let last=original
  for(let i=1;i<=20;i++) {
    last=await ask(one,'人数改为'+(20+i)+'人，其他不变',{restart:i===12,last})
    assert.ok(last.includes('参与人数'+(20+i)+'人') && last.includes('换场至少10分钟'),last)
  }
  assert.equal(calls,42)
  const rollback=await ask(one,'回到上一版')
  assert.match(rollback,/39人/u)
  assert.equal(await ask(one,'恢复到第1版',{restart:true}),original)
  assert.equal(calls,42)
  const page=await one.center({kind:'versions',page:1})
  assert.ok(isWorkPage(page))
  assert.equal(page.total,23)
  const {id,rootId}=page.list[0]
  const current=await one.center({kind:'work',id})
  assert.ok(isWork(current))
  assert.equal(current.parentId,rootId)
  assert.equal(current.answer,original)
  assert.equal(current.brief,question)
  const first=await one.center({kind:'timeline',cursor:null})
  assert.ok(isTimeline(first) && first.nextCursor && first.list.some(row=>row.resumed))
  const next=await one.center({kind:'timeline',cursor:first.nextCursor})
  assert.ok(isTimeline(next) && !next.hasMore && next.list.length===3)
  assert.equal(first.list[0].calls.length,0)
  assert.ok(next.list.every(row=>row.calls.length===2 && row.calls.every(c=>c.estimate===null && c.cost===null)))
  assert.ok(!JSON.stringify(first).includes('松风书社'))
  console.log('PASS 20 轮修订，未交付版本不可见，两次冷恢复，按编号及上版回退零请求，跨页统计无重复')

  const content=lessonOptions[0]
  const pending=await one.center({kind:'feedback',id,content})
  assert.ok(isLesson(pending) && pending.statusCode===10)
  const update={kind:'change',id:pending.id,versionNo:1,action:'enable'} as const
  for(const q of [{kind:'work',id},{kind:'remove',id:rootId},{kind:'feedback',id,content},update] as const)
    await assert.rejects(two.center(q))
  const none=await two.center({kind:'timeline',cursor:first.nextCursor})
  assert.ok(isTimeline(none) && !none.list.length)
  assert.match(await ask(two,'恢复到第1版'),/没有找到/u)
  assert.match(await ask(one,'人数改成42人',{session:randomUUID()}),/没有找到/u)
  assert.equal(calls,42)
  const cross=randomUUID(),cmd='续作项目 '+id+'，'
  for(const user of [one,two]) {
    const target=user===one?randomUUID():id
    assert.match(await ask(user,'续作项目 '+target+'，人数改成18人',{session:cross}),/没有找到/u)
  }
  assert.equal(calls,42)
  const amended=await ask(one,cmd+'人数改成18人，预算不变',{session:cross,restart:true,last:original})
  assert.match(amended,/18人/u)
  const editions=await one.center({kind:'versions',page:1})
  assert.ok(isWorkPage(editions))
  const saved=editions.list[0]
  assert.equal(saved.rootId,rootId)
  assert.equal(saved.parentId,id)
  assert.equal(saved.versionNo,24)
  assert.ok(!saved.title.includes(id))
  const note=await ask(one,'续作项目 '+saved.id+'，项目待办：核实会场开放日期',{session:cross,last:amended})
  assert.match(note,/核实会场开放日期/u)
  assert.match(await ask(one,'人数改成15人',{session:cross,last:note}),/核实会场开放日期/u)
  // 另一会话的项目更新不能改变原会话隐式引用的来源。
  const here=await ask(one,'人数改成25人',{last:original})
  assert.match(here,/25人/u)
  assert.doesNotMatch(here,/核实会场开放日期/u)
  console.log('PASS 明确指定跨会话版本、冷启动、增量约束、待办继承、版本隔离和编号不出站')
  await ask(one,question)
  await one.center(update)
  await assert.rejects(one.center(update))
  await ask(one,question,{style:content})
  await one.center({...update,versionNo:2,action:'disable'})
  await ask(one,question)
  await one.center({...update,versionNo:3,action:'edit',content:lessonOptions[1]})
  await ask(one,question)
  await one.center({...update,versionNo:4,action:'enable'})
  await ask(one,question,{style:lessonOptions[1]})
  await one.center({...update,versionNo:5,action:'delete'})
  assert.deepEqual(await one.center({kind:'lessons'}),[])
  await ask(one,question)
  await one.center({kind:'remove',id:rootId})
  await assert.rejects(one.center({kind:'work',id}))
  const count=calls
  assert.match(await ask(one,cmd+'人数改为17人',{session:randomUUID()}),/没有找到/u)
  assert.equal(calls,count)
  console.log('PASS 跨账号及跨会话拦截，反馈确认、编辑再确认、停用、删除与冲突，项目级删除保留计量')
} finally {await Promise.all([a.close(),b.close()])}
