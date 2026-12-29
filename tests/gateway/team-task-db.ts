import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { closeRun, createRun, readReceipt, recoveryWorker } from '../../apps/gateway/agent-recovery.ts'
import { chatService, type Turn } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import type { Binding, Store } from '../../apps/gateway/store.ts'
import { runTaskTool } from '../../apps/gateway/task-tools.ts'
import { RecoveryStatus, RunStage } from '../../packages/contracts/agent-recovery.ts'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import { ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import type { Input } from '../../packages/contracts/memory.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'

interface Account {store:Store;binding:Binding}
interface Job extends Account {turn:Turn;input:Input;marker:string}
interface Request {
  messages:{role:string;content:string}[]
  tools?:{function:{name:string;parameters:object}}[]
  tool_choice:string|{type:string;function:{name:string}}
}
const tasks=['find_duplicates','sort_filter','aggregate_data','generate_table'] as const
// 特意改变分派次序，用不同用量核对每个角色的登记与结算。
const order=[tasks[1],tasks[0],tasks[2],tasks[3]]
const templates=[21,22,23,22,24,25]
const question='，按数量降序，查重并生成表格'
const header='| 项目 | 数量 | 单位 |\n| --- | --- | --- |\n'
const examples=[
  {text:'协作处理：甲12盒，乙8盒，甲12盒，丙19盒'+question,
    answer:'合计51盒。\n\n'+header+'| 丙 | 19 | 盒 |\n| 甲 | 12 | 盒 |\n| 甲 | 12 | 盒 |\n| 乙 | 8 | 盒 |\n\n原始清单重复项为甲（盒） 第1、3行。'},
  {text:'多智能体协作：丁15件，戊3件，丁15件，己9件'+question,
    answer:'合计42件。\n\n'+header+'| 丁 | 15 | 件 |\n| 丁 | 15 | 件 |\n| 己 | 9 | 件 |\n| 戊 | 3 | 件 |\n\n原始清单重复项为丁（件） 第1、3行。'},
]

async function prepare({store,binding}:Account,input:Input):Promise<Job> {
  const {sessionId,eventId,text}=input
  const marker=randomUUID()
  const turn:Turn={binding,text,eventKey:digest('chat',sessionId,eventId),sessionKey:digest('chat',sessionId),
    refs:[],scope:analyze(text).scope,recoveryVersion:3,omitHistory:false,source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const check=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(check.rows[0].ok,true)
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  return {store,binding,turn,marker,input}
}

function worker({store,marker,input}:Job,request:typeof fetch) {
  const images=imageApi(store,()=>assert.fail('清单协作禁止生图'))
  const chat=chatService(store,'synthetic-team-only',images,request)
  const recovery=recoveryWorker(store,chat.respond,async(id,prior)=>id===marker && !prior?input:null)
  recovery.close()
  return recovery
}

function usage({store,binding,turn}:Job) {
  return store.transaction(binding,db=>db.query(
    `SELECT step_no,template_version,status_code,input_tokens,output_tokens FROM app.chat_usage
     WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[binding.employeeId,turn.eventKey]))
}

function model(job:Job,base:number,loseBranch=false) {
  const bodies:Request[]=[]
  let active=0,peak=0
  let pending:unknown
  let running:Awaited<ReturnType<typeof receipt>>
  const request:typeof fetch=async(_,init)=>{
    const body:Request=JSON.parse(String(init?.body))
    const n=bodies.push(body)
    const name=body.tools?.[0]?.function.name
    const tokens={prompt_tokens:base+n,completion_tokens:n}
    if(name) {
      // 让四个请求都能进入替身，再逐个归还响应。串行实现的峰值只会是 1。
      peak=Math.max(peak,++active)
      if(active===order.length) {
        pending=(await usage(job)).rows
        running=await receipt(job,job.marker)
      }
      await setImmediate()
      active--
      if(loseBranch && name==='find_duplicates') throw Error('模拟单个分支回执丢失')
      const message={role:'assistant',content:null,tool_calls:[
        {type:'function',id:'call_'+n,function:{name,arguments:'{}'}},
      ]}
      return Response.json({choices:[{message,finish_reason:'tool_calls'}],usage:tokens})
    }
    const content=JSON.stringify(n===1?{tasks:order}:{answer:'错误合计999盒，已删除重复行。'})
    return Response.json({choices:[{message:{role:'assistant',content},finish_reason:'stop'}],usage:tokens})
  }
  async function verify(answer?:string) {
    const {turn,input,marker}=job
    assert.equal(peak,order.length)
    assert.equal(bodies.length,loseBranch?5:6)
    assert.equal(running?.statusCode,RecoveryStatus.Working)
    assert.equal(running?.reply,'')
    assert.deepEqual(running?.progress.slice(-4),[150,160,150,170].map(operationCode=>({
      kindCode:ChatStep.Task,operationCode,phaseCode:10,
    })))
    assert.deepEqual(pending,templates.slice(0,5).map((template_version,i)=>({
      step_no:i+1,template_version,status_code:i===0?ChatStatus.Completed:ChatStatus.Registered,
      input_tokens:i===0?base+1:null,output_tokens:i===0?1:null,
    })))
    for(const [i,body] of bodies.entries()) {
      assert.deepEqual(body.messages.map(m=>m.role),['system','user'])
      const raw=JSON.stringify(body)
      for(const hidden of [input.text,input.eventId,input.sessionId,marker,turn.eventKey,turn.sessionKey])
        assert.ok(!raw.includes(hidden))
      assert.doesNotMatch(raw,/get_task_context|validate_result|personal_preferences|_image|call_\d|清单先列明细/u)
      const user=JSON.parse(body.messages[1].content)
      if(i===0 || i===5) {
        assert.equal(body.tools,undefined)
        assert.equal(body.tool_choice,'none')
        if(i===0) assert.deepEqual(user,{tasks})
        else {
          const data=turn.task?.input
          assert.ok(data)
          assert.deepEqual(user,{draft:answer,results:order.map(name=>({name,data:runTaskTool(name,data,input.text)}))})
        }
      } else {
        const name=order[i-1]
        assert.deepEqual(user,{task:name})
        assert.deepEqual(body.tool_choice,{type:'function',function:{name}})
        assert.deepEqual(body.tools?.map(t=>t.function.name),[name])
        assert.deepEqual(body.tools?.[0].function.parameters,{type:'object',properties:{},additionalProperties:false})
        for(const other of order) if(other!==name) assert.ok(!raw.includes(other))
      }
      if(i<5) assert.doesNotMatch(raw,/甲|乙|丙|丁|戊|己|\d+(?:件|盒)/u)
    }
    const {rows}=await usage(job)
    assert.deepEqual(rows,templates.slice(0,bodies.length).map((template_version,i)=>{
      const lost=loseBranch && order[i-1]==='find_duplicates'
      return {step_no:i+1,template_version,status_code:lost?ChatStatus.Unconfirmed:ChatStatus.Completed,
        input_tokens:lost?null:base+i+1,output_tokens:lost?null:i+1}
    }))
  }
  return {request,verify}
}

function receipt({store,binding}:Account,marker:string) {
  return store.transaction(binding,db=>readReceipt(db,binding,marker))
}

async function success(job:Job,other:Account,index:number) {
  const {store,binding,marker,turn}=job
  const mock=model(job,100*(index+1))
  const stream:ChatProgress[]=[]
  const answer=await worker(job,mock.request).run(turn,event=>stream.push(event))
  assert.equal(answer,examples[index].answer)
  await mock.verify(answer)
  const own=await receipt(job,marker)
  assert.equal(own?.statusCode,RecoveryStatus.Completed)
  assert.equal(own?.reply,answer)
  assert.deepEqual(own?.progress,stream)
  for(const phase of [10,20]) {
    const roles=stream.flatMap(e=>e.kindCode===ChatStep.Task && e.operationCode>=140 && e.phaseCode===phase?[e.operationCode]:[])
    assert.deepEqual(roles,[140,150,160,150,170,180])
  }
  const completed=stream.flatMap(e=>e.kindCode===ChatStep.Task && e.operationCode<140 && e.phaseCode===20?[e.operationCode]:[])
  assert.deepEqual(completed,[70,60,40,90,80,110,130])
  assert.equal(await receipt(other,marker),undefined)
  assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
}

async function restricted(owner:Account) {
  const {store,binding}=owner
  const job=await prepare(owner,{sessionId:randomUUID(),eventId:randomUUID(),text:'多智能体协作：云杉17盒，天青41盒，合计'})
  const sent:Request[]=[]
  const answer=await worker(job,async(_,init)=>{
    const body:Request=JSON.parse(String(init?.body))
    const n=sent.push(body)
    const name='aggregate_data'
    const message=n===2?{role:'assistant',content:null,tool_calls:[
      {type:'function',id:'call_2',function:{name,arguments:'{}'}},
    ]}:{role:'assistant',content:JSON.stringify(n===1?{tasks:[name]}:{answer:'合计58盒。'})}
    return Response.json({choices:[{message,finish_reason:n===2?'tool_calls':'stop'}],
      usage:{prompt_tokens:10,completion_tokens:4}})
  }).run(job.turn)
  assert.equal(sent.length,3)
  assert.doesNotMatch(JSON.stringify(sent),/云杉|天青/u)
  assert.match(sent[2].messages[1].content,/58/u)
  assert.match(answer,/合计58盒/u)
  assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
}

async function resume(owner:Account) {
  const {store,binding}=owner
  for(const phase of [140,150]) {
    const job=await prepare(owner,{sessionId:randomUUID(),eventId:randomUUID(),text:examples[0].text})
    const mock=model(job,400)
    await assert.rejects(worker(job,mock.request).run(job.turn,event=>{
      if(event.kindCode===ChatStep.Task && event.operationCode===phase && event.phaseCode===20)
        throw Error('模拟阶段间中断')
    }),/模拟阶段间中断/u)
    assert.equal((await usage(job)).rowCount,phase===140?1:5)
    await store.transaction(binding,async db=>assert.equal((await db.query(
      "UPDATE app.agent_run SET lease_until=clock_timestamp()-interval '1 second' WHERE employee_id=$1 AND marker=$2 AND stage_code=10",
      [binding.employeeId,job.marker])).rowCount,1))
    await Promise.all([worker(job,mock.request).tick(),worker(job,mock.request).tick()])
    const own=await receipt(job,job.marker)
    assert.equal(own?.statusCode,RecoveryStatus.Completed)
    assert.equal(own?.reply,examples[0].answer)
    await mock.verify(own.reply)
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
  }
}

/** 查重单独失败和查重、制表同时失败。两名专员补做时，第 7 步仍为专员，第 8 步才是复核。 */
async function retrySpecialists(owner:Account,other:Account) {
  const {store,binding}=owner
  const retryOperation:number=390
  for(const failed of [[3],[3,5]]) {
    const job=await prepare(owner,{sessionId:randomUUID(),eventId:randomUUID(),text:examples[0].text})
    const sent:Request[]=[]
    const mock=model(job,500)
    const request:typeof fetch=async(url,init)=>{
      const step=sent.push(JSON.parse(String(init?.body)))
      const response=await mock.request(url,init)
      if(failed.includes(step))
        return Response.json({error:{type:'internal_error',message:'temporary'}},{status:500})
      return response
    }
    await assert.rejects(worker(job,request).run(job.turn,event=>{
      if(event.kindCode===ChatStep.Task && event.operationCode===retryOperation && event.phaseCode===20)
        throw Error('模拟专员补做前重启')
    }),/专员补做前重启/u)
    const ledger=[...templates.slice(0,5),...failed.map(n=>templates[n-1]),25].map((template_version,i)=>{
      const step_no=i+1
      const rejected=failed.includes(step_no)
      return {step_no,template_version,status_code:rejected?ChatStatus.Unconfirmed:ChatStatus.Completed,
        input_tokens:rejected?null:500+step_no,output_tokens:rejected?null:step_no}
    })
    assert.equal(sent.length,5)
    assert.deepEqual((await usage(job)).rows,ledger.slice(0,5))
    assert.equal((await receipt(job,job.marker))?.statusCode,RecoveryStatus.Working)
    assert.equal(await receipt(other,job.marker),undefined)
    await store.transaction(binding,async db=>assert.equal((await db.query(
      "UPDATE app.agent_run SET lease_until=now()-interval '1 second' WHERE employee_id=$1 AND marker=$2 AND stage_code=10",
      [binding.employeeId,job.marker])).rowCount,1))
    await Promise.all([worker(job,request).tick(),worker(job,request).tick()])
    assert.deepEqual((await usage(job)).rows,ledger)
    assert.equal(sent.length,ledger.length)
    assert.deepEqual(sent.slice(1,5).map(body=>body.tools?.[0].function.name),order)
    assert.deepEqual(sent.slice(5,-1),failed.map(n=>sent[n-1]))
    const input=job.turn.task?.input
    assert.ok(input)
    assert.deepEqual(JSON.parse(sent[sent.length-1].messages[1].content),{
      draft:examples[0].answer,results:order.map(name=>({name,data:runTaskTool(name,input,job.input.text)})),
    })
    const own=await receipt(job,job.marker)
    assert.equal(own?.statusCode,RecoveryStatus.Completed)
    assert.equal(own?.reply,examples[0].answer)
    const tools=own.progress.flatMap(e=>e.kindCode===ChatStep.Task && e.phaseCode===20 &&
      [70,60,40,90].includes(e.operationCode)?[e.operationCode]:[])
    assert.deepEqual(tools,[70,60,40,90])
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
  }
  console.info('PASS 清单四路分工只补做确认失败的专员，重启后原序核对工具，逐步计量到第 8 步')
}

async function twoFailures(a:Account,b:Account) {
  const job=await prepare(a,{sessionId:randomUUID(),eventId:randomUUID(),text:examples[1].text})
  let count=0
  const request:typeof fetch=async(_,init)=>{
    const body:Request=JSON.parse(String(init?.body))
    const name=body.tools?.[0]?.function.name
    const wrong=name==='find_duplicates'
    const again=name==='sort_filter'
    const call=(id:string)=>({type:'function',id,function:{name,arguments:wrong?'{"payload":1}':'{}'}})
    const n=++count
    const message={role:'assistant',...name?{content:null,tool_calls:again?[call('t1'),call('t2')]:[call('t1')]}
      :{content:JSON.stringify({tasks:order})}}
    return Response.json({choices:[{message,finish_reason:name?'tool_calls':'stop'}],
      usage:{prompt_tokens:60+n,completion_tokens:n}})
  }
  await assert.rejects(worker(job,request).run(job.turn),/协作步骤未能核实/u)
  await worker(job,request).tick()
  assert.equal(count,5)
  const rows=(await usage(job)).rows
  assert.deepEqual(rows.map(r=>r.status_code),[20,30,30,20,20])
  assert.deepEqual(rows.map(r=>r.input_tokens),[61,62,63,64,65])
  assert.equal((await receipt(job,job.marker))?.statusCode,RecoveryStatus.Stopped)
  assert.equal(await receipt(b,job.marker),undefined)
}

async function automatic(a:Account,b:Account) {
  for(const stop of [0,140,160]) {
    const job=await prepare(a,{sessionId:randomUUID(),eventId:randomUUID(),text:examples[0].text.replace('协作处理：','')})
    const sent:Request[]=[]
    const request:typeof fetch=async(_,init)=>{
      const body:Request=JSON.parse(String(init?.body))
      const n=sent.push(body)
      const name=body.tools?.[0]?.function.name
      const message=name?{role:'assistant',content:null,tool_calls:[
        {type:'function',id:'call_'+n,function:{name,arguments:'{}'}},
      ]}:{role:'assistant',content:JSON.stringify(n===1?{tasks:['find_duplicates','generate_table']}:{answer:'合计误报'})}
      return Response.json({choices:[{message,finish_reason:name?'tool_calls':'stop'}],
        usage:{prompt_tokens:10,completion_tokens:4}})
    }
    const first=worker(job,request)
    if(!stop) assert.equal(await first.run(job.turn),examples[0].answer)
    else {
      await assert.rejects(first.run(job.turn,event=>{
        if(event.kindCode===ChatStep.Task && event.operationCode===stop && event.phaseCode===20) throw Error('模拟自动协作中断')
      }),/模拟自动协作中断/u)
      await job.store.transaction(job.binding,db=>db.query(
        "UPDATE app.agent_run SET lease_until=now()-interval '1 second' WHERE marker=$1 AND stage_code=10",[job.marker]))
      await Promise.all([worker(job,request).tick(),worker(job,request).tick()])
    }
    assert.deepEqual(JSON.parse(sent[0].messages[1].content),{tasks:['find_duplicates','generate_table']})
    assert.equal(sent.length,4)
    assert.deepEqual(sent.slice(1,-1).map(r=>r.tools?.[0]?.function.name),['find_duplicates','generate_table'])
    assert.doesNotMatch(JSON.stringify(sent.slice(0,-1)),/甲|乙|丙|12盒/u)
    const report=JSON.parse(sent[3].messages[1].content)
    assert.deepEqual(report.results.map((r:{name:string})=>r.name),['sort_filter','aggregate_data','find_duplicates','generate_table'])
    assert.deepEqual((await usage(job)).rows.map(r=>r.template_version),[21,23,24,25])
    const own=await receipt(job,job.marker)
    assert.equal(own?.reply,examples[0].answer)
    assert.equal(own.progress.filter(e=>e.kindCode===ChatStep.Task && e.operationCode===240).length,1)
    assert.equal(await receipt(b,job.marker),undefined)
    assert.ok(await a.store.transaction(a.binding,db=>closeRun(db,a.binding,job.marker,RunStage.Delivered)))
  }
}

/** 仅由隔离数据库演练入口调用。相同会话号与消息号同时运行，不能借另一员工的回执取到答案。 */
export async function teamTasks(a:Account,b:Account) {
  assert.ok(process.argv.includes('--isolated') && process.argv.includes('--agent-team'))
  assert.notEqual(a.binding.employeeId,b.binding.employeeId)
  const sessionId=randomUUID(),eventId=randomUUID()
  const jobs=await Promise.all([a,b].map((owner,i)=>prepare(owner,{sessionId,eventId,text:examples[i].text})))
  assert.equal(jobs[0].turn.eventKey,jobs[1].turn.eventKey)
  await Promise.all([success(jobs[0],b,0),success(jobs[1],a,1)])
  await automatic(a,b)
  await twoFailures(a,b)
  await restricted(a)
  await resume(a)
  await retrySpecialists(a,b)
  const lost=await prepare(a,{sessionId:randomUUID(),eventId:randomUUID(),text:examples[0].text})
  const mock=model(lost,300,true)
  const stream:ChatProgress[]=[]
  await assert.rejects(worker(lost,mock.request).run(lost.turn,event=>stream.push(event)),/协作步骤未能核实/u)
  await worker(lost,mock.request).tick()
  await mock.verify()
  const stopped=await receipt(lost,lost.marker)
  assert.equal(stopped?.statusCode,RecoveryStatus.Stopped)
  assert.match(stopped?.reply??'',/待核实/u)
  assert.deepEqual(stopped?.progress,stream)
  assert.deepEqual(stream.slice(-4),[150,160,150,170].map(operationCode=>({kindCode:ChatStep.Task,operationCode,phaseCode:operationCode===160?30:20})))
  assert.equal(await receipt(b,lost.marker),undefined)
  console.info('PASS 同号双账号清单协作，四路并行、分工隔离、独立计量、错误终稿纠正，分支回执丢失不复核也不重发')
}
