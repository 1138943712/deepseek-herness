/** sh scripts/test-connectors.sh。必须由私有网络内全新集群与合成清单启动。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { RunStage } from '../../packages/contracts/agent-recovery.ts'
import { closeRun,createRun,readReceipt,recoveryWorker } from '../../apps/gateway/agent-recovery.ts'
import { readAgentPolicy } from '../../apps/gateway/agent-settings-runtime.ts'
import { chatService,type Turn } from '../../apps/gateway/chat-service.ts'
import { runConnector } from '../../apps/gateway/connector-agent.ts'
import type { ConnectorSend } from '../../apps/gateway/connector-transport.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest,memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore,type Store,type Binding } from '../../apps/gateway/store.ts'

assert.ok(process.argv.includes('--isolated'))
const stores=[createStore(10),createStore(20)]
type Account={store:Store;binding:Binding}
async function account(store:Store) {
  const binding=await store.current()
  assert.ok(binding)
  await store.transaction(binding,async db=>{
    const {rows:[row]}=await db.query("SELECT current_setting('pilot.connector_test',true)='new-cluster' AND current_user='pilot_app' AS ok")
    assert.equal(row.ok,true)
  })
  return {store,binding}
}

const csv='核对CSV行数\n名称,数量\n苹果,3\n鸭梨,'
const remote='查询外部指标：销售汇总'
const key='synthetic-only'
async function exercise({store,binding}:Account,other:Account,text:string,
  mode:'csv'|'disabled'|'denied'|'remote'|'restart') {
  const sessionId=randomUUID(),eventId=randomUUID(),marker=randomUUID()
  const eventKey=digest('chat',sessionId,eventId)
  const input={sessionId,eventId,text}
  const turn:Turn={text,eventKey,sessionKey:digest('chat',sessionId),binding,refs:[],omitHistory:true,recoveryVersion:3,
    source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    if(mode==='disabled') {
      const policy=await readAgentPolicy(db)
      turn.policy={...policy,tools:{...policy.tools,aggregate_data:false}}
    }
    return createRun(db,turn,marker,input)
  })
  const allowed=mode!=='denied' && mode!=='disabled'
  const outside=mode==='remote'||mode==='restart'
  let calls=0,reads=0
  const request:typeof fetch=async(_,init)=>{
    assert.ok(allowed)
    const raw=String(init?.body)
    assert.doesNotMatch(raw,/苹果|鸭梨|metrics\.example|synthetic-token|私有说明|姓名/u)
    const body=JSON.parse(raw)
    const usage={prompt_tokens:15,completion_tokens:3}
    if(++calls===1) {
      const name=outside?'read_metrics':'count_csv_rows'
      assert.equal(body.tools.length,1)
      assert.equal(body.tools[0].function.name,name)
      assert.equal(body.messages.length,2)
      return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls:[
        {id:'tool_call_1',type:'function',function:{name,arguments:'{}'}}]},finish_reason:'tool_calls'}],usage})
    }
    assert.equal(calls,2)
    assert.equal(body.tools,undefined)
    const receipt=body.messages.at(-1)
    assert.equal(receipt.role,'tool')
    assert.equal(receipt.tool_call_id,'tool_call_1')
    const data=JSON.parse(receipt.content)
    assert.deepEqual(data,outside?{笔数:8,合计元:'20.00',有数据:true}:{数据行数:2,列数:2,空白格数:1})
    const content=JSON.stringify({order:Object.keys(data).reverse()})
    return Response.json({choices:[{message:{role:'assistant',content},finish_reason:'stop'}],usage})
  }
  const send:ConnectorSend=async data=>{
    assert.ok(outside)
    assert.equal(++reads,1)
    assert.deepEqual(data,{url:'https://metrics.example.com/today',token:'synthetic-token-only'})
    return {status:200,media:'application/json',body:JSON.stringify({sales:8,price:'20.00',present:true,姓名:'私有说明'})}
  }
  const images=imageApi(store,()=>assert.fail('只读工具不能生图'))
  const service=chatService(store,key,images,request)
  const makeWorker=()=>{
    const worker=recoveryWorker(store,outside?(turn,signal,progress)=>
      runConnector({turn,store,key,request,signal,progress,remaining:()=>45000},send):service.respond,
      async(m,prior)=>m===marker && !prior ? input:null)
    worker.close()
    return worker
  }
  if(mode==='restart') {
    await assert.rejects(makeWorker().run(turn,event=>{
      if(event.kindCode===50 && event.operationCode===450 && event.phaseCode===20) throw Error('模拟中断')
    }),/模拟中断/u)
    assert.equal(calls,1)
    assert.equal(reads,1)
    await store.transaction(binding,async db=>assert.equal((await db.query(`UPDATE app.agent_run
      SET lease_until=clock_timestamp()-interval '2 seconds' WHERE employee_id=$1 AND marker=$2
      AND stage_code IN (10,20)`,[binding.employeeId,marker])).rowCount,1))
    await makeWorker().tick()
  } else await makeWorker().run(turn)
  const answer=(await store.transaction(binding,db=>readReceipt(db,binding,marker)))?.reply
  assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,marker)),undefined)
  if(!allowed) assert.match(answer??'',/未开放/u)
  else assert.equal(answer,outside?'销售汇总\n有数据　是\n合计元　20.00\n笔数　8':'CSV 表格核对\n空白格数　1\n列数　2\n数据行数　2')
  assert.equal(reads,outside?1:0)
  assert.equal(calls,allowed?2:0)
  await store.transaction(binding,async db=>{
    const usage=(await db.query(`SELECT template_version,status_code FROM app.chat_usage
      WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[binding.employeeId,eventKey])).rows
    assert.deepEqual(usage.map(r=>[r.template_version,r.status_code]),allowed?[[35,20],[36,20]]:[])
    assert.ok(await closeRun(db,binding,marker,RunStage.Delivered))
    assert.equal((await db.query('SELECT 1 FROM app.image_task')).rowCount,0)
  })
}
const pairModes=['parallel','restart_first','restart_second','restart_compare','mismatch','local','no_compare',
  'empty','conditional_restart','conditional_conflict','conditional_negative','conditional_bad_flag','conditional_denied'] as const
type PairMode=typeof pairModes[number]|'unapproved'
async function pairExercise({store,binding}:Account,other:Account,mode:PairMode) {
  const sessionId=randomUUID(),eventId=randomUUID(),marker=randomUUID()
  const eventKey=digest('chat',sessionId,eventId)
  const local=mode==='local'||mode==='no_compare'
  const conditional=mode==='empty'||mode.startsWith('conditional_')
  const stopAfterFirst=conditional && mode!=='conditional_restart'
  const text=local?'请比较这两份CSV的数据行数\n姓名,价格\n苹果,8\n梨,2\n---\n名称,数量\n青菜,'
    :mode==='conditional_denied'?'先查外部指标销售汇总，有数据再查未授权并比较'
    :conditional?'先查外部指标销售汇总，有数据再查历史汇总并比较':'请对比销售汇总和历史汇总的外部指标'
  const input={sessionId,eventId,text}
  const turn:Turn={text,eventKey,sessionKey:digest('chat',sessionId),binding,refs:[],omitHistory:true,recoveryVersion:3,
    source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    if(mode==='no_compare') {
      const policy=await readAgentPolicy(db)
      turn.policy={...policy,tools:{...policy.tools,compare_data:false}}
    }
    return createRun(db,turn,marker,input)
  })
  const order=mode==='unapproved'||mode==='no_compare'||mode==='conditional_denied'?[]:
    stopAfterFirst?[['read_first']]:
    conditional?[['read_first'],['read_second'],['compare_metrics'],[]]:
    mode==='mismatch'?[['read_second'],['read_first']]:
    mode==='parallel'?[['read_second','read_first'],['compare_metrics'],[]]:
    [['read_second'],['read_first'],['compare_metrics'],[]]
  let calls=0
  const reads:string[]=[]
  const request:typeof fetch=async(_,init)=>{
    const raw=String(init?.body)
    assert.doesNotMatch(raw,/苹果|青菜|metrics\.example|synthetic-token|私有说明|姓名|价格/u)
    const body=JSON.parse(raw)
    const names=order[calls++]
    assert.ok(names)
    const replies=body.messages.filter((m:{role:string})=>m.role==='tool')
    assert.equal(replies.length,order.slice(0,calls-1).flat().length)
    if(conditional) {
      assert.deepEqual(body.tools?.map((t:{function:{name:string}})=>t.function.name)??[],names)
      if(calls>=2) {
        assert.equal(replies[0].tool_call_id,'tool_read_first')
        assert.deepEqual(JSON.parse(replies[0].content),{笔数:8,合计元:'20.30',有数据:true})
      }
      if(calls>=3) {
        assert.equal(replies[1].tool_call_id,'tool_read_second')
        assert.deepEqual(JSON.parse(replies[1].content),{笔数:3,合计元:'20.20',有数据:true})
      }
    }
    if(!names.length) {
      assert.equal(body.tools,undefined)
      assert.deepEqual(JSON.parse(replies.at(-1).content),local?{数据行数:'1',列数:'0',空白格数:'-1'}:{笔数:'5',合计元:'0.1',有数据:true})
    }
    for(const name of names) assert.ok(body.tools.some((t:{function:{name:string}})=>t.function.name===name))
    const answer=names.length?{tool_calls:names.map(name=>({id:'tool_'+name,type:'function',function:{name,arguments:'{}'}}))}:
      {content:'{"decision":"finish"}'}
    return Response.json({choices:[{message:{role:'assistant',...answer},finish_reason:names.length?'tool_calls':'stop'}],
      usage:{prompt_tokens:15,completion_tokens:3}})
  }
  const send:ConnectorSend=async data=>{
    const history=data.url.endsWith('/history')
    assert.equal(data.token,history?'synthetic-token-history':'synthetic-token-only')
    reads.push(history?'history':'today')
    const sales=history?3:mode==='empty'||mode==='conditional_conflict'?0:mode==='conditional_negative'?-1:8
    const present=mode==='conditional_bad_flag'?1:mode!=='empty'
    const price=history?'20.20':mode==='mismatch'?true:'20.30'
    return {status:200,media:'application/json',body:JSON.stringify({sales,price,present,姓名:'私有说明'})}
  }
  const images=imageApi(store,()=>assert.fail('只读工具不能生图'))
  const service=chatService(store,key,images,request)
  function worker() {
    const item=recoveryWorker(store,local?service.respond:(turn,signal,progress)=>
      runConnector({turn,store,key,request,signal,progress,remaining:()=>45000},send),
      async(m,prior)=>m===marker && !prior ? input:null)
    item.close()
    return item
  }
  const interrupt=mode==='conditional_restart'?1:['','restart_first','restart_second','restart_compare'].indexOf(mode)
  if(interrupt>0) {
    await assert.rejects(worker().run(turn,event=>{
      if(event.kindCode===50 && event.operationCode===450 && event.phaseCode===20 && calls===interrupt) throw Error('模拟中断')
    }),/模拟中断/u)
    assert.equal(calls,interrupt)
    if(conditional) assert.deepEqual(reads,['today'])
    await store.transaction(binding,async db=>assert.equal((await db.query(`UPDATE app.agent_run
      SET lease_until=clock_timestamp()-interval '2 seconds' WHERE employee_id=$1 AND marker=$2
      AND stage_code IN (10,20)`,[binding.employeeId,marker])).rowCount,1))
    await worker().tick()
  } else await worker().run(turn)
  const answer=(await store.transaction(binding,db=>readReceipt(db,binding,marker)))?.reply??''
  assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,marker)),undefined)
  assert.equal(calls,order.length,mode)
  assert.deepEqual(reads,!order.length||local?[]:stopAfterFirst?['today']:conditional?['today','history']:['history','today'])
  if(!order.length) assert.match(answer,/未开放/u)
  else if(mode==='empty') assert.match(answer,/空记录.*未查询/u)
  else if(stopAfterFirst) assert.match(answer,/无法确认.*未查询第二/u)
  else if(mode==='mismatch') assert.match(answer,/相同口径/u)
  else assert.match(answer,local?/数据行数　2 \/ 1　差值 1/u:/合计元　20.30 \/ 20.20　差值 0.1/u)
  await store.transaction(binding,async db=>{
    const {rows}=await db.query(`SELECT template_version,status_code,input_tokens,output_tokens FROM app.chat_usage
      WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[binding.employeeId,eventKey])
    assert.deepEqual(rows.map(r=>[r.template_version,r.status_code,Number(r.input_tokens),Number(r.output_tokens)]),
      order.map(names=>[names.length?35:36,20,15,3]))
    assert.equal((await db.query('SELECT 1 FROM app.work_steps($1) WHERE kind_code=10',[eventKey])).rowCount,order.flat().length)
    assert.ok(await closeRun(db,binding,marker,RunStage.Delivered))
    assert.equal((await db.query('SELECT 1 FROM app.image_task')).rowCount,0)
  })
}

try {
  const [a,b]=await Promise.all(stores.map(account))
  await exercise(a,b,csv,'csv')
  await exercise(b,a,csv,'disabled')
  await exercise(b,a,remote,'denied')
  await exercise(a,b,'查询外部指标：未授权','denied')
  await exercise(a,b,remote,'remote')
  await exercise(a,b,remote,'restart')
  for(const mode of pairModes) await pairExercise(a,b,mode)
  await pairExercise(b,a,'unapproved')
  console.log(`只读工具隔离测试通过，${pairModes.length+7} 个场景，模拟数据与传输，无外部调用。`)
} finally {await Promise.all(stores.map(store=>store.close()))}
