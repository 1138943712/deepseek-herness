import { createServer } from 'node:http'
import { once } from 'node:events'
import { gateway } from '../../plugins/harness/gateway.ts'
import { serveMemory } from '../../apps/gateway/memory-bridge.ts'
/** sh scripts/test-image-runtime.sh --agent-phase3。在无外网的一次性 PostgreSQL 中重建网关，全部使用合成回执。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { closeRun, createRun, dispatch, persistStep, readReceipt, recoveryWorker } from '../../apps/gateway/agent-recovery.ts'
import { chatService, registerUsage, settleUsage, type Turn } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, type Binding, type Store } from '../../apps/gateway/store.ts'
import { taskTemplateVersion } from '../../apps/gateway/task-agent.ts'
import { RecoveryStatus, RunStage } from '../../packages/contracts/agent-recovery.ts'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import { ChatStep } from '../../packages/contracts/chat-progress.ts'
import { analyze, memoryDirectives } from '../../packages/contracts/memory-rules.ts'

assert.ok(process.argv.includes('--isolated') && process.argv.includes('--agent-phase3'))
interface Input {sessionId:string;eventId:string;text:string}
interface Account {store:Store;binding:Binding}
interface Scenario extends Account {turn:Turn;marker:string;input:Input}
interface Request {
  messages:{role:string;content:string;tool_call_id?:string}[]
  tools?:{function:{name:string}}[]
}
const inputs=new Map<string,Input|null>()
const first='甲17盒，乙29盒'
const accountA=createStore(10), accountB=createStore(20)

async function isolated(store:Store):Promise<Account> {
  const binding=await store.current()
  assert.ok(binding)
  await store.transaction(binding,async db=>{
    const check=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(check.rows[0].ok,true)
  })
  return {store,binding}
}

async function prepare(account:Account,text:string,sessionId:string=randomUUID(),eventId:string=randomUUID()):Promise<Scenario> {
  const {store,binding}=account
  const input={sessionId,eventId,text}
  const marker=randomUUID()
  inputs.set(eventId,input)
  const policy=memoryDirectives(text)
  const turn:Turn={binding,eventKey:digest('chat',sessionId,eventId),sessionKey:digest('chat',sessionId),
    refs:[],text,scope:analyze(text).scope,recoveryVersion:3,source:{sessionId,sourceMessageId:eventId,outputIndex:1},
    omitHistory:policy.ignore || policy.discardHistory || policy.inquiry || policy.overrides.length>0}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  assert.ok(turn.policy)
  return {store,binding,turn,input,marker}
}

function receipt({store,binding,marker}:Scenario) {
  return store.transaction(binding,db=>readReceipt(db,binding,marker))
}
async function expire({store,binding,marker}:Scenario) {
  const result=await store.transaction(binding,db=>db.query(
    "UPDATE app.agent_run SET lease_until=clock_timestamp()-interval '1 second' WHERE employee_id=$1 AND marker=$2 AND stage_code=10",
    [binding.employeeId,marker]))
  assert.equal(result.rowCount,1)
}

async function delivered(job:Scenario,count:number) {
  const {store,binding,marker,turn}=job
  const result=await receipt(job)
  assert.equal(result?.statusCode,RecoveryStatus.Completed)
  assert.ok(result)
  await store.transaction(binding,async db=>{
    const {rows}=await db.query('SELECT step_no,status_code,template_version FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no',
      [binding.employeeId,turn.eventKey])
    assert.deepEqual(rows,Array.from({length:count},(_,i)=>({step_no:i+1,status_code:ChatStatus.Completed,template_version:taskTemplateVersion})))
    assert.ok(await closeRun(db,binding,marker,RunStage.Delivered))
    assert.equal(await closeRun(db,binding,marker,RunStage.Delivered),false)
    const run=await db.query('SELECT checkpoint,task_sources FROM app.agent_run WHERE employee_id=$1 AND marker=$2',[binding.employeeId,marker])
    assert.equal(run.rows[0].checkpoint,null)
    if(run.rows[0].task_sources) {
      assert.equal(run.rows[0].task_sources.includes(job.input.text),false)
      assert.equal(run.rows[0].task_sources.includes(job.input.eventId),false)
    }
  })
  return result
}

function model(...actions:string[]) {
  const requests:Request[]=[]
  const request:typeof fetch=async(_,init)=>{
    const payload:Request=JSON.parse(String(init?.body))
    requests.push(payload)
    const step=requests.length
    const action=actions[step-1]
    if(action==='lost') throw Error('模拟回执丢失')
    if(!action) return Response.json({}, {status:503})
    const content=action==='finish'?JSON.stringify({action:'chat',answer:'错误合计999盒。'}):null
    const name=action==='wrong_args'?'aggregate_data':action
    const args=action==='wrong_args'?{employeeId:'forged'}:action==='list_personal_preferences'?{topic:'order'}:
      action==='get_preference'?{index:1}:{}
    const message={role:'assistant',content,...content?{}:{tool_calls:[{
      type:'function',id:'call_'+step,function:{name,arguments:JSON.stringify(args)},
    }]}}
    return Response.json({choices:[{message,finish_reason:content?'stop':'tool_calls'}],usage:{prompt_tokens:11,completion_tokens:4}})
  }
  function verify() {
    assert.equal(requests.length,actions.length)
    for(const [i,body] of requests.entries()) {
      const action=actions[i]
      const available=body.tools?.map(tool=>tool.function.name)??[]
      if(!['finish','wrong_args','lost','unknown_tool'].includes(action)) assert.ok(available.includes(action),action)
      assert.equal(body.messages.filter(m=>m.role==='user').length,1)
      assert.doesNotMatch(JSON.stringify(body),/generate_image|edit_image|analyze_image|forged|错误合计999盒/u)
    }
  }
  return {request,requests,verify}
}

// 每次均创建空缓存的 service，确认重启不依赖上一个实例的内存。手动 tick 以控制接管时机。
function worker({store,marker,input}:Pick<Scenario,'store'|'marker'|'input'>,mock:ReturnType<typeof model>) {
  const images=imageApi(store,()=>assert.fail('禁止生图'))
  const chat=chatService(store,'synthetic-only',images,mock.request)
  const recovery=recoveryWorker(store,chat.respond,async(id,prior)=>id===marker ? inputs.get(prior??input.eventId) : null)
  recovery.close()
  return recovery
}

async function run(job:Scenario,...actions:string[]) {
  const mock=model(...actions)
  const answer=await worker(job,mock).run(job.turn)
  mock.verify()
  const result=await delivered(job,mock.requests.length)
  assert.equal(result.reply,answer)
  return {answer,progress:result.progress,requests:mock.requests}
}

async function learn({store,binding}:Account) {
  await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    const event={sessionKey:digest(randomUUID()),eventKey:digest(randomUUID())}
    assert.ok(await memory.claim(event))
    const [item]=analyze('以后清单先列明细').candidates
    assert.ok(item.explicit)
    await memory.learn(event,item)
  })
}

async function journey(owner:Account,other:Account) {
  const session=randomUUID()
  const begin=await prepare(owner,first+'。这次先给汇总。',session)
  const a=await run(begin,'aggregate_data','finish')
  assert.match(a.answer,/^合计46盒/u)
  assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,begin.marker)),undefined)
  const foreign=await prepare(other,'再加丙8盒',session)
  assert.deepEqual(foreign.turn.sources,[])
  assert.match((await run(foreign)).answer,/提供完整清单/u)
  const detached=await prepare(owner,'按习惯整理')
  assert.match((await run(detached)).answer,/提供完整清单/u)
  const b=await run(await prepare(owner,'再加丙8盒',session))
  assert.match(b.answer,/合计54盒/u)
  assert.equal(b.requests.length,0)
  const c=await run(await prepare(owner,'乙改成27盒',session))
  assert.match(c.answer,/合计52盒/u)
  for(const result of [b,c]) assert.ok(result.progress.some(event=>event.kindCode===ChatStep.Task && event.operationCode===230))
  const habit=await prepare(owner,'按习惯整理',session)
  const d=await run(habit,'list_personal_preferences','aggregate_data','finish')
  assert.equal(d.answer,'甲17盒，乙27盒，丙8盒。\n合计52盒。')
  assert.match(d.requests[1].messages.at(-1)?.content??'',/清单先列明细/u)
  const uses=await owner.store.transaction(owner.binding,db=>db.query('SELECT template_version FROM app.memory_use WHERE employee_id=$1 AND event_key=$2',
    [owner.binding.employeeId,habit.turn.eventKey]))
  assert.deepEqual(uses.rows,[{template_version:taskTemplateVersion}])
  const table=await prepare(owner,'再生成一个表格',session)
  assert.equal(table.turn.sources?.length,4)
  const e=await run(table,'aggregate_data','generate_table','finish')
  assert.match(e.answer,/合计52盒/u)
  assert.match(e.answer,/\| 甲 \| 17 \| 盒 \|\n\| 乙 \| 27 \| 盒 \|\n\| 丙 \| 8 \| 盒 \|/u)
  assert.doesNotMatch(JSON.stringify(e.requests),/乙改成27盒|再加丙8盒|这次先给汇总/u)
  for(const body of e.requests) {
    assert.deepEqual(body.messages.filter(m=>m.role==='user'),[{role:'user',content:table.input.text}])
    assert.ok(body.messages.filter(m=>m.role!=='system').every(m=>!m.content?.includes('按习惯整理')))
  }
  assert.ok(e.progress.some(event=>event.kindCode===ChatStep.Task && event.operationCode===90))
  console.info('PASS 五轮重建 46→54→52 盒，偏好明细优先、表格逐行核对、纠错、采用去重和账号会话隔离')
}

async function boundaries(owner:Account) {
  const original=await prepare(owner,first)
  await run(original,'aggregate_data','finish')
  const next=(text:string)=>prepare(owner,text,original.input.sessionId)
  const withPrefs=await run(await next('请先核对偏好，再按我的习惯整理订单。'),
    'list_personal_preferences','get_preference','aggregate_data','finish')
  const list=withPrefs.requests[1].messages.at(-1)
  assert.equal(list?.tool_call_id,'call_1')
  assert.doesNotMatch(list?.content??'',/清单先列明细/u)
  assert.match(withPrefs.requests[2].messages.at(-1)?.content??'',/清单先列明细/u)
  assert.equal(withPrefs.answer,'甲17盒，乙29盒。\n合计46盒。')
  const override=await run(await next('这次不用记忆，先给汇总，再列明细。'),'aggregate_data','finish')
  assert.equal(override.answer,'合计46盒。\n甲17盒，乙29盒。')
  assert.doesNotMatch(JSON.stringify(override.requests),/list_personal_preferences|get_preference|清单先列明细/u)
  const reset=await next('新订单：丁4件')
  assert.deepEqual(reset.turn.sources,[])
  await run(reset,'aggregate_data','finish')
  const added=await next('再加甲1件')
  assert.deepEqual(added.turn.sources?.map(s=>s.eventId),[reset.input.eventId])
  const result=await run(added)
  assert.equal(result.answer,'合计5件。\n丁4件，甲1件。')
  assert.equal(result.requests.length,0)
  const exclusive=await next('只看本条消息，整理订单。')
  assert.deepEqual(exclusive.turn.sources,[])
  assert.match((await run(exclusive)).answer,/提供完整清单/u)
  assert.match((await run(await next('再生成一个表格'))).answer,/提供完整清单/u)
  const timed=await next(first)
  await run(timed,'aggregate_data','finish')
  const aged=await owner.store.transaction(owner.binding,db=>db.query(
    "UPDATE app.agent_run SET changed_at=clock_timestamp()-interval '31 minutes' WHERE employee_id=$1 AND marker=$2 AND stage_code=$3",
    [owner.binding.employeeId,timed.marker,RunStage.Delivered]))
  assert.equal(aged.rowCount,1)
  const expired=await next('再加丙8盒')
  assert.deepEqual(expired.turn.sources,[])
  assert.match((await run(expired)).answer,/提供完整清单/u)
  console.info('PASS 按列表回执取偏好详情，临时覆盖不传记忆，新清单不串旧数据，禁用上文与超时均零请求')
}

async function interrupt(job:Scenario,mock:ReturnType<typeof model>) {
  await assert.rejects(worker(job,mock).run(job.turn,event=>{
    if(event.kindCode===ChatStep.Task && event.phaseCode===20) throw Error('模拟工具已持久化后中断')
  }),/已持久化后中断/u)
  assert.equal(mock.requests.length,1)
  assert.equal((await receipt(job))?.statusCode,RecoveryStatus.Working)
  await expire(job)
}

async function resume(owner:Account) {
  for(const variant of ['normal','edited','removed','session','temporary','cancelled','badReceipt']) {
    const original=await prepare(owner,first)
    await run(original,'aggregate_data','finish')
    // 普通追加已走本地。附带制表仍使用模型，首步读取原始清单后中断。
    const job=await prepare(owner,'再加丙8盒，生成表格',original.input.sessionId)
    const mock=model('get_task_context','aggregate_data','generate_table','finish')
    await interrupt(job,mock)
    const {eventId}=original.input
    if(variant==='removed') inputs.set(eventId,null)
    if(variant==='temporary') inputs.delete(eventId)
    if(variant==='edited') inputs.set(eventId,{...original.input,text:'甲1盒'})
    if(variant==='session') inputs.set(eventId,{...original.input,sessionId:randomUUID()})
    if(variant==='cancelled') assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Cancelled)))
    if(variant==='badReceipt') {
      // 已结转的首步不可改写。额外的未确认登记与断点冲突时不能覆盖它或重新发包。
      await owner.store.transaction(owner.binding,async db=>{
        const result=await db.query(
          'UPDATE app.chat_usage SET status_code=$1 WHERE employee_id=$2 AND event_key=$3 AND step_no=1 AND status_code=$4',
          [ChatStatus.Unconfirmed,owner.binding.employeeId,job.turn.eventKey,ChatStatus.Completed])
        assert.equal(result.rowCount,0)
        assert.ok(await registerUsage(db,owner.binding.employeeId,job.turn.eventKey,taskTemplateVersion,2))
      })
    }
    const fresh=worker(job,mock)
    if(variant==='temporary') {
      await assert.rejects(fresh.tick(),/暂时无法核实/u)
      assert.equal(mock.requests.length,1)
      assert.equal((await receipt(job))?.statusCode,RecoveryStatus.Working)
      inputs.set(eventId,original.input)
      await expire(job)
    }
    await Promise.all([fresh.tick(),worker(job,mock).tick()])
    await fresh.tick()
    if(variant==='normal' || variant==='temporary') {
      mock.verify()
      assert.equal(mock.requests[1].messages.at(-1)?.tool_call_id,'call_1')
      assert.match(mock.requests[1].messages.at(-1)?.content??'',/丙/u)
      assert.match((await delivered(job,4)).reply,/合计54盒/u)
    } else {
      assert.equal(mock.requests.length,1)
      assert.equal((await receipt(job))?.statusCode,RecoveryStatus.Stopped,variant)
    }
  }
  console.info('PASS 断电后两路接管仅推进一次；暂缺原话等待恢复，改动、撤销、串会话、取消或回执失配后停止')
}

async function faults(owner:Account) {
  const repaired=await run(await prepare(owner,first),'wrong_args','aggregate_data','finish')
  assert.match(repaired.answer,/合计46盒/u)
  assert.match(repaired.requests[1].messages[0].content,/invalid_arguments/u)
  assert.ok(repaired.progress.some(event=>event.kindCode===ChatStep.Task && event.operationCode===100))
  const stopped=await run(await prepare(owner,first),'unknown_tool')
  assert.match(stopped.answer,/超出可用工具范围/u)
  const incomplete=await run(await prepare(owner,first),'wrong_args','wrong_args','wrong_args')
  assert.match(incomplete.answer,/无法可靠核实/u)
  const lost=await prepare(owner,first)
  const mock=model('lost')
  await assert.rejects(worker(lost,mock).run(lost.turn))
  await worker(lost,mock).tick()
  mock.verify()
  assert.match((await receipt(lost))?.reply??'',/待核实/u)
  // 通过正常写入接口构造“首步已结算、回执与复算不符”的隔离故障，单独验证工具回放校验。
  const stale=await prepare(owner,first)
  await owner.store.transaction(owner.binding,async db=>{
    const event=stale.turn.eventKey
    assert.ok(await registerUsage(db,owner.binding.employeeId,event,taskTemplateVersion,1))
    await dispatch(db,stale.turn,1)
    await settleUsage(db,owner.binding.employeeId,event,{inputTokens:11,outputTokens:4},true,1)
    const checkpoint=[{calls:[{id:'synthetic_call',name:'get_task_context'}],receipt:digest('synthetic-wrong-tool-result')}]
    await persistStep(db,stale.turn,1,60_000,{checkpoint})
  })
  await expire(stale)
  const never=model()
  await worker(stale,never).tick()
  never.verify()
  assert.equal((await receipt(stale))?.statusCode,RecoveryStatus.Stopped)
  console.info('PASS 错参重新规划，达到上限、越权工具和未确认回执均停止，无自动重发')
}

const oldInput={sessionId:'phase-3-synthetic',eventId:'old-policy',text:first}
async function changedPolicy(owner:Account) {
  const result=await owner.store.transaction(owner.binding,db=>db.query('SELECT marker FROM app.agent_run WHERE employee_id=$1 AND event_key=$2',
    [owner.binding.employeeId,digest('chat',oldInput.sessionId,oldInput.eventId)]))
  assert.equal(result.rowCount,1)
  const marker:string=result.rows[0].marker
  inputs.set(oldInput.eventId,oldInput)
  const mock=model()
  await worker({...owner,marker,input:oldInput},mock).tick()
  mock.verify()
  const old=await owner.store.transaction(owner.binding,db=>readReceipt(db,owner.binding,marker))
  assert.equal(old?.statusCode,RecoveryStatus.Stopped)
  const next=await prepare(owner,first)
  assert.equal(next.turn.policy?.configVersion,2)
  assert.equal(next.turn.policy?.tools.aggregate_data,false)
  assert.match((await run(next)).answer,/未开放/u)
  assert.match((await run(await prepare(owner,'我的清单顺序偏好是什么？'))).answer,/关闭/u)
  assert.equal((await run(await prepare(owner,'计算 12.5×4'),'calculate','finish')).answer,'50')
  console.info('PASS 进程重启后收紧策略，旧任务停止，关闭汇总与记忆后零请求，独立算式仍可执行')
}

// 对齐工作区实际登记路径。短清单和改量不能因为旧的图片意图候选而绕过只读执行器。
async function sockets(owner:Account) {
  const original=globalThis.fetch
  const sessionId=randomUUID()
  const messages=new Map<string,Input>()
  let priorReads=0,imageReads=0
  let marker='',input:Input
  const source=createServer((req,res)=>void (async()=>{
    let raw=''
    for await(const part of req) raw+=part
    const ref=JSON.parse(raw)
    if(req.url!=='/api/v1/agent/source' || marker!==ref.marker) return res.writeHead(410).end()
    if(ref.priorEventId) priorReads++
    const data=ref.priorEventId?messages.get(ref.priorEventId):input
    res.end(JSON.stringify({code:200,message:'已核对',data}))
  })()).listen('/run/relay/agent.sock')
  await once(source,'listening')
  const mock=model('aggregate_data','finish','calculate','finish')
  let active=mock
  globalThis.fetch=(url,init)=>active.request(url,init)
  const images=imageApi(owner.store,()=>assert.fail('禁止生图'))
  const bridge=serveMemory(owner.store,{
    ...images,
    async candidates(...args) {
      imageReads++
      if(active===mock) return images.candidates(...args)
      return [{assetId:'807',sha256:'a'.repeat(64),mode:20}]
    },
    async recentForChat(...args) { imageReads++;return images.recentForChat(...args) },
    async statusForChat(...args) { imageReads++;return images.statusForChat(...args) },
  },{chat:'mock-only'})
  try {
    await once(bridge,'listening')
    for(const [text,expected] of [[first,'46盒'],['再加丙8盒','54盒'],['乙改成27盒','52盒'],['计算 (17+27+8)*3','156']]) {
      marker=randomUUID()
      input={text,sessionId,eventId:randomUUID()}
      assert.equal((await gateway('/turn',{...input,pureText:true,recoveryVersion:3,marker})).status,204)
      const stream:unknown[]=[]
      const previousRequests=mock.requests.length
      const reply=await gateway('/api/v1/chat',{marker},undefined,event=>stream.push(event))
      assert.equal(reply.status,200)
      assert.ok(JSON.parse(reply.body).data.reply.includes(expected))
      assert.equal(mock.requests.length-previousRequests,text===first || text.startsWith('计算')?2:0)
      const receipt=await gateway('/api/v1/agent/recover',{marker})
      assert.deepEqual(JSON.parse(receipt.body).data.progress,stream)
      assert.equal((await gateway('/api/v1/agent/delivered',{marker})).status,200)
      messages.set(input.eventId,input)
    }
    mock.verify()
    console.info('PASS 工作区真实登记与私有流，短清单、修改和算式不开放图片工具，展示进度逐项一致')
    // 使用文字结束回执，只验证 v3 入口实际下发的权限，不执行图片工具或创建任何生图任务。
    for(const [text,name] of [
      ['来个霓虹雨夜里的纸飞机','generate_image'],
      ['给我生成一张海报，背景换成橙色','generate_image'],
      ['再浅一点','edit_image'],
      ['把上一张图的背景改为白色','edit_image'],
      ['识别上一张图里的主体和颜色','analyze_image'],
      ['不要读历史。查一下上一张图生成好了吗',''],
    ]) {
      active=model('finish')
      marker=randomUUID()
      input={text,sessionId,eventId:randomUUID()}
      const before=[priorReads,imageReads]
      assert.equal((await gateway('/turn',{...input,pureText:true,recoveryVersion:3,marker})).status,204,text)
      assert.equal((await gateway('/api/v1/chat',{marker})).status,200,text)
      assert.equal(active.requests.length,1,text)
      const [body]=active.requests
      assert.deepEqual(body.tools?.map(tool=>tool.function.name)??[],name?[name]:[],text)
      if(name) {
        const run=await owner.store.transaction(owner.binding,db=>db.query(
          'SELECT 1 FROM app.agent_run WHERE employee_id=$1 AND event_key=$2',
          [owner.binding.employeeId,digest('chat',sessionId,input.eventId)]))
        assert.equal(run.rowCount,0,text)
        assert.equal((await gateway('/api/v1/agent/recover',{marker})).status,404,text)
      } else {
        assert.deepEqual([priorReads,imageReads],before)
        assert.deepEqual(body.messages.filter(item=>item.role!=='system'),[{role:'user',content:text}])
        assert.equal((await gateway('/api/v1/agent/delivered',{marker})).status,200)
      }
      messages.set(input.eventId,input)
    }
    console.info('PASS v3 原生生图、改图和识图各有独立权限，未登记文字断点，禁读时不取旧消息和图片')
  } finally {
    globalThis.fetch=original
    bridge.close()
    source.close()
  }
}

try {
  const a=await isolated(accountA),b=await isolated(accountB)
  if(process.argv.includes('--policy-changed')) await changedPolicy(a)
  else {
    await sockets(a)
    await learn(a)
    await journey(a,b)
    await boundaries(a)
    await resume(a)
    await faults(a)
    await interrupt(await prepare(a,first,oldInput.sessionId,oldInput.eventId),model('aggregate_data'))
  }
  for(const {store,binding} of [a,b]) {
    assert.equal((await store.transaction(binding,db=>db.query('SELECT 1 FROM app.image_task WHERE employee_id=$1',[binding.employeeId]))).rowCount,0)
  }
} finally {await Promise.all([accountA.close(),accountB.close()])}
