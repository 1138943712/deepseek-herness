/** 由 --agent-team 的断网临时库入口调用。两位员工复用相同消息号，但问题、计数和回执必须隔离。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { closeRun,createRun,readReceipt,recoveryWorker } from '../../apps/gateway/agent-recovery.ts'
import { chatService,registerUsage,settleUsage,type Turn } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest,memoryStore } from '../../apps/gateway/memory-store.ts'
import type { Binding,Store } from '../../apps/gateway/store.ts'
import { taskTemplateVersion } from '../../apps/gateway/task-agent.ts'
import { RecoveryStatus,RunStage } from '../../packages/contracts/agent-recovery.ts'
import { ChatStep,type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import type { Input } from '../../packages/contracts/memory.ts'

interface Account {store:Store;binding:Binding}
const receipt=({store,binding}:Account,marker:string)=>store.transaction(binding,db=>readReceipt(db,binding,marker))

async function prepare(owner:Account,input:Input,prior:Input[]=[]) {
  const {store,binding}=owner
  const {sessionId,eventId,text}=input
  const eventKey=digest('chat',sessionId,eventId),marker=randomUUID()
  const turn:Turn={binding,eventKey,sessionKey:digest('chat',sessionId),text,refs:[],omitHistory:false,
    recoveryVersion:3,source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const {rows:[row]}=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(row.ok,true)
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  const chat=chatService(store,'synthetic-only',imageApi(store,()=>assert.fail('禁止生图')),async()=>assert.fail('禁止外发'))
  function worker() {
    const w=recoveryWorker(store,chat.respond,async(id,event)=>id!==marker?null:
      event===undefined?input:prior.find(item=>item.eventId===event)??null)
    w.close()
    return w
  }
  const finish=(stage:typeof RunStage.Delivered|typeof RunStage.Cancelled)=>
    store.transaction(binding,db=>closeRun(db,binding,marker,stage))
  const usage=()=>store.transaction(binding,async db=>(await db.query(
    'SELECT 1 FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2',[binding.employeeId,eventKey])).rowCount)
  return {worker,turn,marker,usage,finish}
}

async function check(owner:Account,other:Account,first:Input,follow:Input,expected:string[]) {
  const prior:Input[]=[]
  for(const [i,input] of [first,follow].entries()) {
    const job=await prepare(owner,input,prior)
    const events:ChatProgress[]=[]
    const response=await job.worker().run(job.turn,event=>events.push(event))
    assert.equal(response,expected[i])
    assert.deepEqual(events,[70,40,80,230].map(operationCode=>({kindCode:ChatStep.Task,operationCode,phaseCode:20})))
    assert.deepEqual(await receipt(owner,job.marker),{statusCode:RecoveryStatus.Completed,reply:response,progress:events})
    assert.equal(await receipt(other,job.marker),undefined)
    assert.equal(await job.usage(),0)
    // 同一事件只允许一次交付。旧执行者重入不能覆盖或作废已完成回执。
    await assert.rejects(job.worker().run(job.turn),/执行权已失效/u)
    assert.equal((await receipt(owner,job.marker))?.reply,response)
    assert.equal(await job.finish(RunStage.Delivered),true)
    assert.equal(await job.finish(RunStage.Delivered),false)
    prior.push(input)
  }
  const stale=await prepare(owner,{sessionId:first.sessionId,eventId:randomUUID(),text:'只给合计'},
    [{...first,text:'改写后的原消息'},follow])
  await assert.rejects(stale.worker().run(stale.turn))
  assert.equal((await receipt(owner,stale.marker))?.statusCode,RecoveryStatus.Stopped)
  assert.equal(await stale.usage(),0)
}

export async function localTasks(a:Account,b:Account) {
  assert.ok(process.argv.includes('--isolated') && process.argv.includes('--agent-team'))
  assert.notEqual(a.binding.employeeId,b.binding.employeeId)
  const sessionId=randomUUID(),first=randomUUID(),follow=randomUUID()
  await Promise.all([
    check(a,b,{sessionId,eventId:first,text:'甲13盒，乙7盒，甲13盒，丙23盒，按数量降序，只给汇总'},
      {sessionId,eventId:follow,text:'再加丁16盒，只给汇总'},['56盒','72盒']),
    check(b,a,{sessionId,eventId:first,text:'戊16件，己11件，己11件，庚6件，筛选数量大于10件，只给合计'},
      {sessionId,eventId:follow,text:'戊改成12件，只给汇总'},['38件','34件']),
  ])
  const plan=()=>prepare(a,{sessionId:randomUUID(),eventId:randomUUID(),text:'甲1盒，乙7盒，只给合计'})
  const {store,binding}=a
  const job=await plan()
  await store.transaction(binding,async db=>assert.equal((await db.query(
    "UPDATE app.agent_run SET lease_until=clock_timestamp()-interval '1 second' WHERE employee_id=$1 AND marker=$2 AND stage_code=10",
    [binding.employeeId,job.marker])).rowCount,1))
  await Promise.all([job.worker().tick(),job.worker().tick()])
  assert.equal((await receipt(a,job.marker))?.reply,'8盒')
  assert.ok(await job.finish(RunStage.Delivered))
  assert.equal(await job.usage(),0)
  const cancelled=await plan()
  assert.ok(await cancelled.finish(RunStage.Cancelled))
  await assert.rejects(cancelled.worker().run(cancelled.turn),/执行权已失效/u)
  assert.equal(await cancelled.usage(),0)
  // 已经存在的旧请求（即使已成功结算）不得转成本地结果或重复记账。
  const previous=await plan()
  await store.transaction(binding,async db=>{
    assert.ok(await registerUsage(db,binding.employeeId,previous.turn.eventKey,taskTemplateVersion,1))
    await settleUsage(db,binding.employeeId,previous.turn.eventKey,{inputTokens:12,outputTokens:1},true,1)
  })
  await assert.rejects(previous.worker().run(previous.turn))
  assert.equal((await receipt(a,previous.marker))?.statusCode,RecoveryStatus.Stopped)
  assert.equal(await previous.usage(),1)
  console.info('PASS 同号双账号本地汇总、续接和筛选零模型请求，按人隔离，双路恢复、旧执行者、改写及原有登记保护')
}
