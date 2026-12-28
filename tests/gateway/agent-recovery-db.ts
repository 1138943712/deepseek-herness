/** sh scripts/test-image-runtime.sh --agent-recovery：只在一次性 PostgreSQL 验证，所有模型回执由本地构造。 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { serveMemory } from '../../apps/gateway/memory-bridge.ts'
import { gateway } from '../../plugins/harness/gateway.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRun, closeRun, dispatch, persistStep, readReceipt, recoverReceipt, recoveryWorker } from '../../apps/gateway/agent-recovery.ts'
import { chatService, recentChat, registerUsage, settleUsage, type Turn } from '../../apps/gateway/chat-service.ts'
import { chatTemplateVersion } from '../../apps/gateway/deepseek-chat.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore } from '../../apps/gateway/store.ts'
import { RunStage, RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'

assert.ok(process.argv.includes('--isolated') && process.argv.includes('--agent-recovery'))
const store=createStore(10), other=createStore(20)
const current=await store.current(), second=await other.current()
assert.ok(current && second)
const binding=current, foreign=second
const sessionId=randomUUID()
const sessionKey=digest('chat',sessionId)
const text='帮我把这几笔订单整理一下，甲两盒，乙三盒。先核对我保存的排列顺序再回答。'
const answer='共五盒，甲两盒，乙三盒。'
const images=imageApi(store,()=>assert.fail('禁止生图'))
const receipt=(marker:string)=>store.transaction(binding,db=>readReceipt(db,binding,marker))
const expire=(marker:string)=>store.transaction(binding,db=>db.query(
  "UPDATE app.agent_run SET lease_until=now()-interval '1 second' WHERE marker=$1",[marker]))
async function prepare(question=text,recoveryVersion?:2|3,marker:string=randomUUID()) {
  const eventId=randomUUID()
  const input={sessionId,eventId,text:question}
  const turn:Turn={binding,eventKey:digest('chat',sessionId,eventId),sessionKey,refs:[],scope:analyze(question).scope,text:question,
    omitHistory:false,recoveryVersion,source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    return createRun(db,turn,marker,input)
  })
  return {marker,input,turn}
}

async function cancelledSettlements() {
  let sequence=0
  for(const question of ['用一句话介绍秋天','甲17盒，乙29盒']) {
    for(const settleFirst of [false,true]) {
      const {turn,input,marker}=await prepare(question,3,'00000000-0000-4000-af41-00000000000'+(++sequence))
      const started=Promise.withResolvers<void>()
      let external=0
      const model:typeof fetch=async(_url,options)=>{
        external++
        const signal=options?.signal
        assert.ok(signal)
        started.resolve()
        await new Promise<void>((resolve,reject)=>signal.addEventListener('abort',()=>{
          if(settleFirst) resolve()
          else reject(signal.reason)
        },{once:true}))
        return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify({action:'chat',answer:'合成答复'})},
          finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:3}})
      }
      const worker=recoveryWorker(store,chatService(store,'synthetic-only',images,model).respond,async()=>input)
      worker.close()
      const active=assert.rejects(worker.run(turn))
      await Promise.race([started.promise,active.then(()=>assert.fail('未发送合成请求'))])
      const cancel=()=>store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Cancelled))
      if(!settleFirst) assert.equal(await cancel(),true)
      worker.cancel(marker)
      await active
      assert.equal(await cancel(),false)
      assert.equal(external,1)
      assert.match((await receipt(marker))!.reply,/已取消/u)
      await store.transaction(binding,async db=>{
        const usage=await db.query('SELECT status_code,input_tokens,output_tokens FROM app.chat_usage WHERE event_key=$1',[turn.eventKey])
        assert.deepEqual(usage.rows,[settleFirst?{status_code:20,input_tokens:12,output_tokens:3}
          :{status_code:30,input_tokens:null,output_tokens:null}])
      })
    }
  }
  console.info('PASS 聊天和清单各覆盖取消先落库、结算先落库；原回执已取消、请求一次、已知和未知用量独立结算')
}

async function pendingDeliveries() {
  for(const changed of [false,true]) {
    const {turn,input,marker}=await prepare('请汇总上面的数量',3)
    const prior={sessionId,eventId:randomUUID(),text:'甲17盒，乙29盒'}
    const ref={eventId:prior.eventId,hash:digest(sessionId,prior.eventId,prior.text)}
    turn.sources=[ref]
    await store.transaction(binding,async db=>{
      assert.ok(await registerUsage(db,binding.employeeId,turn.eventKey,chatTemplateVersion))
      await dispatch(db,turn,1)
      await settleUsage(db,binding.employeeId,turn.eventKey,{inputTokens:5,outputTokens:3},true)
      await persistStep(db,turn,1,30000,{answer:'46盒'})
    })
    assert.equal((await receipt(marker))?.statusCode,RecoveryStatus.Working)
    assert.equal(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)),false)
    assert.equal(await recoverReceipt(other,foreign,marker,()=>assert.fail('他人不得读取原话')),undefined)
    const unavailable=await recoverReceipt(store,binding,marker,async(_id,event)=>event?undefined:input)
    assert.equal(unavailable?.statusCode,RecoveryStatus.Working)
    assert.equal(unavailable?.reply,'')
    const result=await recoverReceipt(store,binding,marker,async(_id,event)=>event?
      {...prior,text:changed?'甲20盒，乙30盒':prior.text}:input)
    assert.equal(result?.statusCode,changed?RecoveryStatus.Stopped:RecoveryStatus.Completed)
    if(changed) assert.doesNotMatch(result!.reply,/46/u)
    else assert.equal(result?.reply,'46盒')
    assert.equal(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)),!changed)
    await store.transaction(binding,async db=>{
      const usage=await db.query('SELECT status_code,input_tokens,output_tokens FROM app.chat_usage WHERE event_key=$1',[turn.eventKey])
      assert.deepEqual(usage.rows,[{status_code:20,input_tokens:5,output_tokens:3}])
    })
  }
  console.info('PASS 待交付时中断后复查历史来源，暂缺等待、变更停止、正确原答可交付；两个账号隔离、原用量不变')
}
async function learn(phrase:string) {
  await store.transaction(binding,async db=>{
    const check=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(check.rows[0].ok,true)
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    const event={sessionKey,eventKey:digest(randomUUID())}
    assert.ok(await memory.claim(event))
    const [item]=analyze(phrase).candidates
    assert.ok(item.explicit)
    await memory.learn(event,item)
  })
}
const requests:string[]=[]
const provider:typeof fetch=async(_,init)=>{
  requests.push(String(init?.body))
  const n=requests.length
  const fn=n===1 ? {name:'list_personal_preferences',arguments:'{"topic":"order"}'} :
    {name:'get_preference',arguments:'{"index":1}'}
  const message={role:'assistant',...n<=2 ? {content:null,tool_calls:[{type:'function',id:'call_'+n,function:fn}]} :
    {content:JSON.stringify({action:'chat',answer,applied:[1]})}}
  return Response.json({choices:[{message,finish_reason:n<=2?'tool_calls':'stop'}],usage:{prompt_tokens:n,completion_tokens:4}})
}
const service=()=>chatService(store,'synthetic-only',images,provider)

/** 全新网关没有上一轮缓存。必须从同一工作区重新核对原消息，不能把用户正文放进断点。 */
async function contextCases() {
  for(const mode of ['first','tool','edited','missing','foreign']) {
    const eventId=randomUUID(),marker=randomUUID(),sessionId=randomUUID()
    const original={sessionId,eventId:randomUUID(),text:'甲17盒，乙29盒。请先给明细。'}
    const input={sessionId,eventId,text:'请按我的习惯整理上面两笔订单，先核对偏好再回答。'}
    const make=(msg:typeof input):Turn=>({binding,refs:[],text:msg.text,omitHistory:false,
      source:{sessionId,sourceMessageId:msg.eventId,outputIndex:1},scope:analyze(msg.text).scope,
      sessionKey:digest('chat',sessionId),eventKey:digest('chat',sessionId,msg.eventId)})
    const previous=make(original)
    const turn={...make(input),previousEventKey:previous.eventKey}
    const sent:string[]=[]
    const model:typeof fetch=async(_,init)=>{
      sent.push(String(init?.body))
      const n=sent.length
      const call=n===1 ? {name:'list_personal_preferences',arguments:'{"topic":"order"}'} :
        {name:'get_preference',arguments:'{"index":1}'}
      const message={role:'assistant',...n<=2 ? {content:null,tool_calls:[{type:'function',id:'id_'+n,function:call}]} :
        {content:JSON.stringify({action:'chat',answer:'甲17盒，乙29盒。合计46盒。',applied:[1]})}}
      return Response.json({choices:[{message,finish_reason:n<=2?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:4}})
    }
    const first=chatService(store,'test-only',images,model)
    turn.lease=await store.transaction(binding,async db=>{
      const memory=memoryStore(db,binding.employeeId,randomUUID())
      await memory.lock()
      assert.ok(await memory.claim(turn))
      return createRun(db,turn,marker,input,(_turn,revision)=>{
        const history=recentChat()
        history.add(previous,revision,'历史答复丙99盒')
        history.prepareTask(_turn,revision)
      })
    })
    assert.equal(turn.taskData,'甲17盒，乙29盒')
    if(mode!=='first') await assert.rejects(first.respond(turn,new AbortController().signal,()=>{throw Error('模拟断电')}),/模拟断电/u)
    await expire(marker)
    const worker=recoveryWorker(store,chatService(store,'test-only',images,model).respond,async(id,prior)=>{
      if(id!==marker) return null
      if(!prior) return input
      assert.equal(prior,original.eventId)
      if(mode==='missing') return undefined
      if(mode==='edited') return {...original,text:'甲100盒'}
      if(mode==='foreign') return {...original,sessionId:randomUUID()}
      return original
    })
    worker.close()
    await worker.tick()
    const result=await receipt(marker)
    if(mode==='first'||mode==='tool') {
      assert.equal(result?.reply,'合计46盒。\n甲17盒，乙29盒。')
      assert.equal(sent.length,3)
      await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered))
    } else {
      assert.equal(sent.length,1)
      assert.equal(result?.statusCode,mode==='missing'?RecoveryStatus.Working:RecoveryStatus.Stopped)
      if(mode==='missing') await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Cancelled))
    }
    for(const body of sent) {
      assert.match(body,/甲17盒，乙29盒/u)
      assert.doesNotMatch(body,/丙99盒|请先给明细|generate_image|edit_image/u)
    }
  }
  console.info('PASS 首步前及工具后冷启动均保留订单数量，拒绝串会话、修改和暂缺来源，无旧指令或旧回答')
}


/** 工作区确认消息丢失时，第二次请求仍必须重新读取用户原事件。 */
async function verifiedSocketCases() {
  const originalFetch=globalThis.fetch
  let calls=0,reads=0
  let state:'ok'|'cancel'|'lost'|'changed'='ok'
  let source={sessionId:randomUUID(),eventId:randomUUID(),text:'请核实我平时整理订单的顺序。'}
  let marker=randomUUID()
  const server=createServer((req,res)=>void (async()=>{
    assert.equal(req.url,'/api/v1/agent/source')
    let body=''
    for await(const part of req) body+=part
    assert.deepEqual(JSON.parse(body),{marker})
    ++reads
    if(state==='cancel') return res.writeHead(410).end()
    if(state==='lost') return res.writeHead(503).end()
    const data=state==='changed'?{...source,text:'已换成另一项任务'}:source
    return res.end(JSON.stringify({code:200,message:'已核验',data}))
  })()).listen('/run/relay/agent.sock')
  await once(server,'listening')
  globalThis.fetch=async()=>{
    ++calls
    if(calls===1) state='cancel' // 工作区已写下取消，网关没有收到 /cancel。
    const message=calls===1 ? {role:'assistant',content:null,tool_calls:[{id:'first',type:'function',
      function:{name:'list_personal_preferences',arguments:'{"topic":"order"}'}}]} :
      {role:'assistant',content:JSON.stringify({action:'chat',answer:'已确认',applied:[]})}
    return Response.json({choices:[{message,finish_reason:calls===1?'tool_calls':'stop'}],usage:{prompt_tokens:5,completion_tokens:1}})
  }
  const service=serveMemory(store,images,{chat:'fixture-only'})
  try {
    await once(service,'listening')
    const post=(op:string,body:object={marker})=>gateway('/api/v1/agent/'+op,body)
    const record=async()=>{
      marker=randomUUID()
      source={...source,eventId:randomUUID()}
      assert.equal((await gateway('/turn',{...source,marker,pureText:true,recoveryVersion:2})).status,204)
    }
    const chat=()=>gateway('/api/v1/chat',{marker})
    await record()
    assert.equal((await chat()).status,503)
    assert.equal(reads,2)
    assert.equal(calls,1)
    assert.equal((await receipt(marker))?.statusCode,RecoveryStatus.Stopped)
    assert.equal((await post('cancel')).status,200)
    assert.equal((await post('cancel')).status,200)
    assert.equal((await post('cancel',{marker:randomUUID()})).status,404)
    state='changed'
    await record()
    assert.equal((await chat()).status,503)
    assert.equal(calls,1)
    state='lost'
    await record()
    assert.equal((await chat()).status,503)
    assert.equal((await receipt(marker))?.statusCode,RecoveryStatus.Working)
    assert.equal(calls,1)
    state='ok'
    await expire(marker)
    const worker=recoveryWorker(store,chatService(store,'fixture-only',images).respond)
    worker.close()
    await worker.tick()
    assert.equal(calls,2)
    const {sessionId,eventId,text}=source
    const key={marker,sessionId,eventId,inputHash:digest(sessionId,eventId,text)}
    for(const wrong of [{eventId:randomUUID()},{sessionId:randomUUID()},{inputHash:digest('wrong')}])
      assert.equal((await post('recover',{...key,...wrong})).status,404)
    assert.equal((await post('recover',{...key,extra:1})).status,400)
    const result=await post('recover',key)
    assert.equal(result.status,200)
    assert.equal(JSON.parse(result.body).data.statusCode,RecoveryStatus.Completed)
    assert.equal((await post('delivered')).status,200)
    assert.equal((await post('delivered')).status,200)
    assert.equal((await post('cancel')).status,404)
    assert.equal(calls,2)
    console.info('PASS 工作区先取消且通知丢失后零追加请求，改写和短暂离线均拦截，恢复核对原消息，确认可重复')
  } finally {
    globalThis.fetch=originalFetch
    await Promise.all([server,service].map(s=>new Promise<void>(resolve=>s.close(()=>resolve()))))
  }
}


async function socketCases() {
  const request=globalThis.fetch
  let calls=0, adopted=false, unverifiable=false
  const first=Promise.withResolvers<void>()
  const finish=Promise.withResolvers<void>()
  globalThis.fetch=async(_,init)=>{
    ++calls
    if(calls>2) {
      const payload=JSON.parse(String(init?.body))
      assert.equal(payload.tools,undefined)
      assert.equal(payload.tool_choice,'none')
      assert.match(payload.messages[0].content,/已核实本轮全部适用偏好/u)
      assert.doesNotMatch(payload.messages[0].content,/list_personal_preferences|查 order/u)
    }
    first.resolve()
    await finish.promise
    const message={role:'assistant',content:JSON.stringify({action:'chat',answer:adopted && !unverifiable?'甲17盒，乙29盒。合计46盒。':'模拟已交付',applied:[],matched:adopted?[1]:[]})}
    return Response.json({choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:1}})
  }
  const server=serveMemory(store,images,{chat:'fixture-only'})
  try {
    await once(server,'listening')
    async function record(text:string) {
      const marker=randomUUID()
      const result=await gateway('/turn',{sessionId:randomUUID(),eventId:randomUUID(),marker,pureText:true,text})
      assert.equal(result.status,204)
      return marker
    }
    const action=(operation:string,marker:string)=>gateway('/api/v1/agent/'+operation,{marker})
    const cancelled=await record('请核对我平时整理订单的顺序')
    const active=gateway('/api/v1/chat',{marker:cancelled})
    await Promise.race([first.promise,active.then(()=>assert.fail('未发送首步'))])
    assert.equal((await action('cancel',cancelled)).status,200)
    finish.resolve()
    assert.equal((await active).status,503)
    assert.match(JSON.parse((await action('recover',cancelled)).body).data.reply,/取消/u)
    for(const text of ['再浅一点','帮我改成黑色']) {
      const marker=await record(text)
      assert.equal((await action('recover',marker)).status,404)
    }
    const marker=await record('整理订单，甲一件、乙两件。这次不用记忆。')
    const {body}=await gateway('/api/v1/chat',{marker})
    assert.equal(JSON.parse(body).data.reply,'模拟已交付')
    assert.equal(JSON.parse((await action('recover',marker)).body).data.reply,'模拟已交付')
    assert.equal((await action('delivered',marker)).status,200)
    assert.match(JSON.parse((await action('recover',marker)).body).data.reply,/已送达/u)
    assert.equal((await gateway('/api/v1/agent/recover',{marker,employeeId:'102'})).status,400)
    assert.equal(calls,2)
    for(const mode of ['skipped','cancel','unverified','delivered']) {
      adopted=mode!=='skipped'
      unverifiable=mode==='unverified'
      const marker=await record('请整理清单，甲17盒，乙29盒。')
      const uses=()=>store.transaction(binding,async db=>(await db.query(
        'SELECT template_version FROM app.agent_run JOIN app.memory_use USING(employee_id,event_key) WHERE marker=$1',[marker])).rows)
      assert.deepEqual(await uses(),[])
      const chat=await gateway('/api/v1/chat',{marker})
      assert.equal(chat.status,200,mode)
      assert.deepEqual(await uses(),[])
      assert.equal((await action(mode==='cancel'?'cancel':'delivered',marker)).status,200)
      assert.deepEqual(await uses(),mode==='delivered'?[{template_version:chatTemplateVersion}]:[])
    }
    console.info('PASS 自动匹配未采用、取消和待交付均不计次，送达后仅登记实际采用的版本')
    console.info('PASS 套接字取消隔离迟到回执，改图不进恢复队列，已送达不重复回复，拒绝客户端指定员工')
  } finally {
    globalThis.fetch=request
    finish.resolve()
    server.close()
    await once(server,'close')
  }
}

async function beforeChange() {
  await learn('以后清单先给汇总')
  const {marker,input,turn}=await prepare()
  assert.equal(await other.transaction(foreign,db=>readReceipt(db,foreign,marker)),undefined)
  assert.equal(await other.transaction(foreign,db=>closeRun(db,foreign,marker,RunStage.Cancelled)),false)
  await assert.rejects(service().respond(turn,new AbortController().signal,()=>{throw Error('模拟中断')}),/模拟中断/u)
  const read=()=>store.transaction(binding,async db=>(await db.query(
    'SELECT stage_code,step_no,budget_ms,progress,recover_until,checkpoint,config_version FROM app.agent_run WHERE marker=$1',[marker])).rows[0])
  const ready=await read()
  assert.equal(ready.stage_code,RunStage.Ready)
  assert.equal(ready.step_no,2)
  assert.ok(ready.budget_ms<50000)
  assert.ok(Math.abs(ready.recover_until.getTime()-Date.now()-86400000)<60000)
  assert.deepEqual(ready.progress,[{kindCode:30,count:1}])
  assert.equal(ready.checkpoint.includes('清单'),false)
  assert.equal(ready.checkpoint.includes(text),false)
  const worker=recoveryWorker(store,service().respond,async id=>id===marker ? input : undefined)
  worker.close()
  await worker.tick()
  assert.equal(requests.length,1)
  await expire(marker)
  await Promise.all([worker.tick(),worker.tick()])
  const saved=await read()
  assert.equal(saved.stage_code,RunStage.WaitingDelivery)
  assert.equal(saved.step_no,3)
  assert.ok(saved.budget_ms<ready.budget_ms)
  assert.deepEqual(saved.recover_until,ready.recover_until)
  assert.equal(saved.checkpoint.includes(answer),false)
  assert.equal(requests.length,3)
  assert.equal(JSON.parse(requests[1]).messages.at(-1).tool_call_id,'call_1')
  assert.equal(JSON.parse(requests[2]).messages.at(-1).tool_call_id,'call_2')
  assert.match(JSON.parse(requests[2]).messages.at(-1).content,/汇总/u)
  assert.doesNotMatch(requests.join(''),/generate_image|edit_image|analyze_image/u)
  assert.equal((await receipt(marker))?.reply,answer)
  assert.equal((await receipt(marker))?.progress.length,2)
  await worker.tick()
  await store.transaction(binding,async db=>{
    assert.equal((await db.query('SELECT 1 FROM app.memory_use WHERE event_key=$1',[turn.eventKey])).rowCount,0)
    const usage=await db.query('SELECT step_no,status_code FROM app.chat_usage WHERE event_key=$1 ORDER BY step_no',[turn.eventKey])
    assert.deepEqual(usage.rows,[1,2,3].map(step_no=>({step_no,status_code:20})))
    assert.ok(await closeRun(db,binding,marker,RunStage.Delivered))
    assert.equal(await closeRun(db,binding,marker,RunStage.Delivered),false)
    assert.deepEqual((await db.query('SELECT template_version FROM app.memory_use WHERE event_key=$1',[turn.eventKey])).rows,
      [{template_version:chatTemplateVersion}])
  })
  assert.equal((await read()).checkpoint,null)
  assert.equal((await receipt(marker))?.statusCode,RecoveryStatus.Stopped)
  console.info('PASS 进度提交后中断，两路并发接管仅一次，核实列表后取详情，逐步计量、使用去重、跨账号拒绝和交付清理')
  await contextCases()
  const cancelled=await prepare()
  await store.transaction(binding,db=>closeRun(db,binding,cancelled.marker,RunStage.Cancelled))
  await assert.rejects(service().respond(cancelled.turn,new AbortController().signal))
  assert.match((await receipt(cancelled.marker))!.reply,/取消/u)
  const sent=await prepare()
  await store.transaction(binding,async db=>{
    assert.ok(await registerUsage(db,binding.employeeId,sent.turn.eventKey,chatTemplateVersion))
    await dispatch(db,sent.turn,1)
  })
  await expire(sent.marker)
  await worker.tick()
  assert.match((await receipt(sent.marker))!.reply,/待核实/u)
  assert.equal((await store.transaction(binding,db=>db.query('SELECT status_code FROM app.chat_usage WHERE event_key=$1',[sent.turn.eventKey]))).rows[0].status_code,30)
  const mismatch=await prepare()
  await expire(mismatch.marker)
  const wrong=recoveryWorker(store,service().respond,async()=>input)
  wrong.close()
  await wrong.tick()
  assert.match((await receipt(mismatch.marker))!.reply,/已停止/u)
  const old=await prepare()
  await store.transaction(binding,db=>db.query("UPDATE app.agent_run SET recover_until=now()-interval '1 second' WHERE marker=$1",[old.marker]))
  await worker.tick()
  assert.match((await receipt(old.marker))!.reply,/已过/u)
  const missing=await prepare()
  await expire(missing.marker)
  await worker.tick()
  assert.equal((await receipt(missing.marker))?.statusCode,RecoveryStatus.Working)
  await learn('以后清单先列明细')
  assert.match((await receipt(missing.marker))!.reply,/已停止/u)
  await worker.tick()
  assert.equal(requests.length,3)
  assert.equal((await store.transaction(binding,db=>db.query('SELECT 1 FROM app.image_task'))).rowCount,0)
  console.info('PASS 取消、已发待核实、原消息不符、到期、来源中断和记忆版本变更都没有重发，图片任务 0')
  const early=await prepare()
  await expire(early.marker)
  const temporary=recoveryWorker(store,async()=>{throw Error('短暂连接失败')},async()=>early.input)
  temporary.close()
  await assert.rejects(temporary.tick(),/短暂连接失败/u)
  assert.equal((await receipt(early.marker))?.statusCode,RecoveryStatus.Working)
  await expire(early.marker)
  const resume=recoveryWorker(store,chatService(store,'synthetic-only',images,async()=>{
    requests.push('first')
    const message={role:'assistant',content:JSON.stringify({action:'chat',answer:'合成答复',applied:[]})}
    return Response.json({choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:11,completion_tokens:1}})
  }).respond,async()=>early.input)
  resume.close()
  await Promise.all([resume.tick(),resume.tick()])
  assert.equal((await receipt(early.marker))?.reply,'合成答复')
  assert.equal(requests.length,4)
  console.info('PASS 首次请求登记前重启、短暂故障后再次接管、无进度时交付原答复')
}
async function afterChange() {
  const old=await store.transaction(binding,async db=>{
    assert.equal((await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AS ok")).rows[0].ok,true)
    return (await db.query('SELECT marker,config_version,recover_until FROM app.agent_run WHERE stage_code=30')).rows
  })
  assert.equal(old.length,1)
  assert.equal(old[0].config_version,1)
  assert.ok(Math.abs(old[0].recover_until.getTime()-Date.now()-86400000)<60000)
  assert.equal((await receipt(old[0].marker))?.reply,'合成答复')
  const next=await prepare()
  await store.transaction(binding,async db=>{
    const {rows:[row]}=await db.query('SELECT config_version,recover_until FROM app.agent_run WHERE marker=$1',[next.marker])
    assert.equal(row.config_version,2)
    assert.ok(Math.abs(row.recover_until.getTime()-Date.now()-172800000)<60000)
    await db.query("UPDATE app.agent_run SET recover_until=clock_timestamp()+interval '1 second' WHERE marker=$1",[next.marker])
    assert.equal((await readReceipt(db,binding,next.marker))?.statusCode,RecoveryStatus.Working)
    await db.query('UPDATE app.agent_run SET recover_until=clock_timestamp() WHERE marker=$1',[next.marker])
    assert.equal((await readReceipt(db,binding,next.marker))?.statusCode,RecoveryStatus.Stopped)
    await db.query("UPDATE app.agent_run SET recover_until=now()-interval '12 days' WHERE marker=$1",[next.marker])
  })
  const check=recoveryWorker(store,service().respond,async()=>next.input)
  check.close()
  await check.tick()
  assert.match((await receipt(next.marker))!.reply,/已过/u)
  assert.equal(requests.length,0)
  console.info('PASS 旧任务保留 24 小时，新任务使用 48 小时，截止前一秒、到期和长时间断电无重发')
}
try {
  if(process.argv.includes('--policy-changed')) await afterChange()
  else {await beforeChange();await socketCases();await verifiedSocketCases();await cancelledSettlements();await pendingDeliveries()}
} finally {
  await Promise.all([store.close(),other.close()])
}
