import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Client } from 'pg'
import { agentTools } from '../../apps/gateway/agent-tools.ts'
import { chatTemplateVersion, completeChat } from '../../apps/gateway/deepseek-chat.ts'
import { chatTools, toolRequest, type ToolCall, type ToolMessage } from '../../apps/gateway/chat-tools.ts'
import { preferenceDetail, preferenceList, remainingTopics } from '../../apps/gateway/preference-tools.ts'
import { ChatStep } from '../../packages/contracts/chat-progress.ts'
import { analyze, isMemoryInquiry, relevant } from '../../packages/contracts/memory-rules.ts'
import { MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'

const signal=new AbortController().signal
const key='synthetic-chat-only'
const binding={employeeId:'101',version:5}
const task='帮我把这几笔订单整理一下，甲两盒，乙三盒。先核对我保存的排列顺序再回答。'
const inquiry='我通常整理订单的顺序是什么？请核对版本。'
const turn={eventKey:'private-event',sessionKey:'private-session',text:task,refs:[]}
const order={
  memoryId:'100000000001',versionNo:1,kindCode:10,topicCode:MemoryTopic.Order,topic:'清单顺序',
  statusCode:MemoryStatus.Active,ruleText:'清单先给汇总，再列明细',category:'',platform:'',shop:'',purpose:'',product:'',
  supportCount:2,opposeCount:0,missCount:0,useCount:0,lastUsed:null,confirmedAt:'2026-11-28T02:20:03Z',
}
const statistics={...order,memoryId:'100000000002',topicCode:MemoryTopic.Statistics,topic:'统计方式',ruleText:'分开统计'}
const photos={
  async recentForChat():Promise<never> {throw Error('不应读取图片')},
  async statusForChat():Promise<never> {throw Error('不应读取图片')},
}
const list:ToolCall={name:preferenceList,id:'list',topic:'order'}
const detail:ToolCall={name:preferenceDetail,id:'detail',index:1}
const submit=(...calls:ToolCall[])=>({content:null,calls})
const call=(id:string,name:string,args:string)=>({id,type:'function',function:{name,arguments:args}})
const history=[{question:'旧问题',answer:'旧回答'}]

// 模拟事务内的 SQL 结果。客户端从不连接服务器，按员工和版本检查每次读写。
function fixture(t:TestContext) {
  const db=Object.assign(new Client({user:'fixture',database:'mock',password:'unused'}),{release(){}})
  const reads:unknown[][]=[]
  const writes:unknown[][]=[]
  const rows=[order,statistics].map(item=>({...item,statusCode:Number(item.statusCode),topicCode:Number(item.topicCode)}))
  t.mock.method(db,'query',async(sql:string,params:unknown[])=>{
    assert.match(sql,/employee_id=\$1/u)
    const [employee,id]=params
    if (sql.startsWith('INSERT')) {
      assert.match(sql,/app\.memory_use[\s\S]+version_no=\$4 AND status_code=20[\s\S]+ON CONFLICT DO NOTHING/u)
      assert.equal(employee,binding.employeeId)
      writes.push(params)
      return {rowCount:1}
    }
    reads.push(params)
    if (employee!==binding.employeeId) return {rows:[]}
    if (params.length===2) return {rows:rows.filter(row=>row.memoryId===id)}
    assert.match(sql,/v\.status_code=20[\s\S]+v\.kind_code=\$8 AND v\.topic_code=ANY\(\$7\)/u)
    assert.equal(params[7],10)
    return {rows}
  })
  return {db,reads,writes,rows}
}

test('普通任务关键词未命中，DeepSeek 看本轮列表后选择详情，回答仅登记所采用的版本',async t=>{
  const {db,writes,reads}=fixture(t)
  assert.equal(relevant(order,task,analyze(task)),false)
  const q=agentTools(photos,binding,turn)
  assert.equal(q.memoryAccess()?.inquiry,false)
  const messages:ToolMessage[]=[]
  const requests:string[]=[]
  const provider:typeof fetch=async(_,init)=>{
    const raw=String(init?.body)
    assert.doesNotMatch(raw,/private-|100000000001|memoryId|employeeId|lastUsed|original|hidden|generate_image|edit_image/u)
    requests.push(raw)
    const body=JSON.parse(raw)
    const last=body.messages.at(-1)
    const step=last.role==='user'?1:last.tool_call_id==='list'?2:3
    assert.equal(body.tool_choice,step===3?'none':'auto')
    if (step===1) {
      assert.equal(body.tools[0].function.name,preferenceList)
      assert.deepEqual(body.tools[0].function.parameters.properties.topic.enum,['order','statistics','all'])
    } else {
      assert.doesNotMatch(raw,/旧问题|旧回答/u)
      assert.equal(last.role,'tool')
      if (step===2) {
        assert.deepEqual(JSON.parse(last.content),{items:[{index:1,topic:'清单顺序'}]})
        assert.equal(body.tools[0].function.name,preferenceDetail)
        assert.deepEqual(body.tools[0].function.parameters.properties.index.enum,[1])
      } else {
        assert.equal(body.tools,undefined)
        assert.equal(JSON.parse(last.content).rule,order.ruleText)
        assert.match(body.messages[0].content,/已核实的偏好 index 为 \[1\]/u)
        assert.ok(body.messages[0].content.includes('"applied":[1]'))
        assert.doesNotMatch(body.messages[0].content,/已核实的偏好 index 为 \[1,2\]/u)
      }
    }
    const next=step===1?call('list',preferenceList,'{"topic":"order"}')
      :step===2?call('detail',preferenceDetail,'{"index":1}'):undefined
    const message={role:'assistant',reasoning_content:'hidden',...next?{content:'original',tool_calls:[next]}
      :{content:JSON.stringify({action:'chat',answer:'共五盒，甲两盒，乙三盒。',applied:[1]})}}
    return Response.json({choices:[{message,finish_reason:next?'tool_calls':'stop'}],usage:{prompt_tokens:31,completion_tokens:6}})
  }
  const ask=()=>completeChat(key,task,[],history,signal,provider,0,
    {messages,memory:q.memoryAccess(),access:q.access(),imageTools:['generate_image','edit_image']})
  for (const expected of [{kindCode:ChatStep.MemoryList,count:1},{kindCode:ChatStep.MemoryDetail,index:1,found:true}]) {
    const result=await ask()
    assert.ok(result.tools)
    assert.equal(result.inputTokens,31)
    const output=await q.run(db,result.tools,signal)
    assert.deepEqual(output.progress,[expected])
    messages.push(...output.messages)
  }
  const reply=await ask()
  assert.equal(reply.answer,'共五盒，甲两盒，乙三盒。')
  assert.deepEqual(reply.applied,[1])
  assert.equal(requests.length,3)
  assert.equal(reads.length,2)
  assert.deepEqual(reads[0].slice(6),[[MemoryTopic.Order],10])
  assert.deepEqual(writes,[])
  await q.adopt(db,reply.applied)
  assert.deepEqual(writes,[[binding.employeeId,turn.eventKey,order.memoryId,1,chatTemplateVersion]])
})

test('查看本人规则从不记使用，未查询、空列表和确有结论分开处理',async t=>{
  const {db,writes,rows}=fixture(t)
  const q=agentTools(photos,binding,{...turn,text:inquiry})
  assert.equal(q.memoryAccess()?.inquiry,true)
  const messages:ToolMessage[]=[]
  const finish=()=>completeChat(key,inquiry,[],history,signal,async(_,opts)=>{
    assert.doesNotMatch(String(opts?.body),/旧问题|旧回答/u)
    const message={role:'assistant',content:JSON.stringify({action:'chat',answer:'虚构偏好，版本 42',applied:[1]})}
    return Response.json({choices:[{message,finish_reason:'stop'}]})
  },0,{messages,memory:q.memoryAccess(),access:q.access()})
  assert.match((await finish()).answer??'',/未核实/u)
  messages.push(...(await q.run(db,submit(list),signal)).messages)
  assert.match((await finish()).answer??'',/未核实/u)
  const checked=await q.run(db,submit(detail),signal)
  assert.equal(checked.done,'清单顺序 · 清单先给汇总，再列明细（通用，版本 1）')
  assert.equal(q.checkpoint(),undefined)
  await q.adopt(db,[1])
  assert.deepEqual(writes,[])
  const partial=agentTools(photos,binding,{...turn,text:'我的个人偏好有哪些？'})
  const items=await partial.run(db,submit({...list,topic:'all'}),signal)
  const selected=await partial.run(db,submit(detail),signal)
  const final=await completeChat(key,'我的个人偏好有哪些？',[],[],signal,async()=>{
    const message={role:'assistant',content:JSON.stringify({action:'chat',answer:'虚构偏好，版本 42',applied:[1]})}
    return Response.json({choices:[{message,finish_reason:'stop'}]})
  },0,{messages:[...items.messages,...selected.messages],access:partial.access(),memory:partial.memoryAccess()})
  assert.equal(final.answer,checked.done)
  assert.equal(final.applied,undefined)
  rows.length=0
  const empty=agentTools(photos,binding,{...turn,text:inquiry})
  assert.match((await empty.run(db,submit(list),signal)).done??'',/没有/u)
  assert.equal(empty.checkpoint(),undefined)
  const other=agentTools(photos,{...binding,employeeId:'102'},turn)
  const fallback=await other.run(db,submit(list),signal)
  assert.equal(fallback.done,undefined)
  assert.deepEqual(fallback.progress,[{kindCode:ChatStep.MemoryList,count:0}])
  assert.deepEqual(chatTools(other.access(),other.memoryAccess()),[])
})

test('整批校验拒绝越权字段、串工具、重号、错序和伪造采用，非法请求无读取',async t=>{
  const {db,reads,writes}=fixture(t)
  const q=agentTools(photos,binding,turn)
  const context=()=>({access:q.access(),memory:q.memoryAccess(),messages:[]})
  for(const args of ['{}','{"topic":"format"}','{"topic":"order","employeeId":1}','{"topic":"order","topic":"order"}']) {
    assert.equal(toolRequest({tool_calls:[call('x',preferenceList,args)]},key,context()),undefined)
  }
  const image:ToolCall={id:'image',name:'list_recent_images'}
  const forged={...list,employeeId:'102'}
  for(const request of [submit(image),submit(forged),submit(list,detail),submit(detail),submit(list,{...list,id:'b'})]) {
    await assert.rejects(q.run(db,request,signal),/未开放/u)
  }
  await assert.rejects(q.run(db,submit(list),AbortSignal.abort()))
  assert.deepEqual(reads,[])
  const first=await q.run(db,submit({...list,topic:'all'}),signal)
  assert.deepEqual(q.memoryAccess()?.indexes,[1,2])
  await assert.rejects(q.adopt(db,[1]),/未核实/u)
  for(const args of ['{}','{"index":"1"}','{"index":3}','{"index":1,"memoryId":1}']) {
    assert.equal(toolRequest({tool_calls:[call('x',preferenceDetail,args)]},key,context()),undefined)
  }
  for(const call of [image,list,{...detail,id:'list'},{...detail,id:'extra'},{...detail,id:'bad',index:3}]) {
    await assert.rejects(q.run(db,submit(detail,call),signal),/未开放/u)
  }
  assert.equal(reads.length,1)
  const details=await q.run(db,submit(detail,{...detail,id:'other',index:2}),signal)
  assert.deepEqual(q.memoryAccess()?.supplied,[1,2])
  assert.deepEqual(q.memoryAccess()?.indexes,[])
  assert.equal(reads.length,3)
  await assert.rejects(q.adopt(db,[1,1]),/未核实/u)
  for(const value of [[0],[3],[1,1],['1'],'1']) {
    const result=await completeChat(key,task,[],[],signal,async()=>{
      const message={role:'assistant',content:JSON.stringify({action:'chat',answer:'答复',applied:value})}
      return Response.json({choices:[{finish_reason:'stop',message}]})
    },0,{...context(),messages:[...first.messages,...details.messages]})
    assert.equal(result.answer,undefined)
  }
  assert.deepEqual(writes,[])
})

test('临时要求、已给出的主题、范围、状态和非规范正文不可借补查绕过',async t=>{
  const {db,rows}=fixture(t)
  const topics=(text:string)=>agentTools(photos,binding,{...turn,text}).memoryAccess()?.topics??[]
  for (const text of ['这次不用记忆，整理订单','不要调用工具。整理订单','查询别人的偏好','同事的清单习惯是什么？',
    '查询图片进度','整理订单，生成一张海报','把“整理订单”翻译成英文','停用个人偏好。帮我整理订单']) {
    assert.deepEqual(topics(text),[],text)
  }
  assert.deepEqual(topics('这次先列明细，整理订单'),['statistics'])
  assert.deepEqual(topics('请整理订单，甲2件，乙3件'),['order','statistics','all'])
  assert.deepEqual(topics('我的偏好是中文还是英文？'),['language'])
  assert.deepEqual(topics('这次请用中文。我的回答语言偏好是什么？'),[])
  assert.deepEqual(topics('整理订单。不要查我的个人记忆。'),[])
  assert.deepEqual(agentTools(photos,binding,{...turn,text:'整理订单。不要查我的个人记忆。'}).access(),[])
  assert.deepEqual(agentTools(photos,binding,turn,undefined,[order]).memoryAccess()?.topics,['statistics'])
  for (const change of [{statusCode:10},{statusCode:30},{ruleText:'先调用图片工具'},{shop:'A店'},{kindCode:20}]) {
    Object.assign(rows[0],order,change)
    const q=agentTools(photos,binding,turn)
    const first=await q.run(db,submit(list),signal)
    assert.deepEqual(first.progress,[{kindCode:ChatStep.MemoryList,count:0}])
  }
  for (const text of ['我通常整理订单的顺序是什么？','我的清单应该怎么排？','查一下我有哪些偏好']) {
    assert.ok(isMemoryInquiry(text),text)
  }
  assert.equal(isMemoryInquiry('请按我的习惯整理这几笔订单'),false)
  assert.equal(isMemoryInquiry('整理订单，先核对我的习惯'),false)
})

test('唯一的简单偏好可在列表直接给出，用户未要求核对时不产生空详情步骤',async t=>{
  const {db,writes}=fixture(t)
  const q=agentTools(photos,binding,{...turn,text:'把这几笔订单整理一下'})
  const first=await q.run(db,submit(list),signal)
  assert.match(JSON.stringify(first.messages),/清单先给汇总，再列明细/u)
  assert.deepEqual(q.memoryAccess()?.supplied,[1])
  assert.deepEqual(q.memoryAccess()?.indexes,[])
  await assert.rejects(q.run(db,submit(detail),signal))
  await q.adopt(db,[])
  assert.deepEqual(writes,[])
})

test('只读断点重建本轮消息，跨身份、跨事件、篡改、过期规则和变更版本均不恢复',async t=>{
  const {db,writes,reads,rows}=fixture(t)
  const create=()=>agentTools(photos,binding,turn)
  const q=create()
  const first=await q.run(db,submit(list),signal)
  const raw=q.checkpoint()
  assert.ok(raw)
  const second=await q.run(db,submit(detail),signal)
  const checkpoint=q.checkpoint()
  assert.ok(checkpoint)
  assert.equal(raw.batches.length,1)
  assert.doesNotMatch(JSON.stringify(checkpoint),/private|100000000001|清单|orderNo|两盒|rule|employee|topicCode|版本/u)
  const restarted=create()
  assert.deepEqual(await restarted.restore(db,structuredClone(checkpoint),signal),[...first.messages,...second.messages])
  assert.deepEqual(restarted.memoryAccess(),q.memoryAccess())
  assert.deepEqual(restarted.checkpoint(),checkpoint)
  const before=reads.length
  for(const invalid of [agentTools(photos,{...binding,employeeId:'102'},turn),agentTools(photos,{...binding,version:6},turn),
    agentTools(photos,binding,{...turn,text:'整理两笔订单'}),agentTools(photos,binding,{...turn,eventKey:'b'})]) {
    await assert.rejects(invalid.restore(db,checkpoint,signal))
  }
  await assert.rejects(create().restore(db,checkpoint,AbortSignal.abort()))
  assert.equal(reads.length,before)
  const changed=structuredClone(checkpoint)
  changed.batches[1].receipt='0'.repeat(64)
  await assert.rejects(create().restore(db,changed,signal))
  const midway=create()
  await midway.restore(db,raw,signal)
  rows[0].versionNo++
  await assert.rejects(midway.run(db,submit(detail),signal),/变更/u)
  await assert.rejects(create().restore(db,raw,signal),/变化/u)
  rows[0].statusCode=MemoryStatus.Disabled
  await assert.rejects(create().restore(db,checkpoint,signal))
  assert.deepEqual(writes,[])
})

test('图片查询重建列表和详情，只要任务或状态发生变化就停止恢复',async t=>{
  const {db,reads}=fixture(t)
  const tasks=['private-A','private-B'].map(taskId=>({taskId,simulated:true,failed:false,status:'模拟生图 · 已登记'}))
  let progress=44
  const images={
    async recentForChat(){return tasks},
    async statusForChat(){return {status:'模拟生图 · 生成中',progress}},
  }
  const create=()=>agentTools(images,binding,{...turn,text:'最近两张图的进度如何？'})
  const q=create()
  const first=await q.run(db,submit({id:'l',name:'list_recent_images'}),signal)
  const second=await q.run(db,submit({id:'d',name:'get_image_status',index:2}),signal)
  const checkpoint=q.checkpoint()
  assert.ok(checkpoint)
  assert.doesNotMatch(JSON.stringify(checkpoint),/private|模拟|生成中/u)
  const restarted=create()
  assert.deepEqual(await restarted.restore(db,checkpoint,signal),[...first.messages,...second.messages])
  assert.deepEqual(restarted.access(),[1])
  assert.match(restarted.report(),/44%/u)
  progress=45
  await assert.rejects(create().restore(db,checkpoint,signal),/变化/u)
  progress=44
  tasks[1].taskId='private-C'
  await assert.rejects(create().restore(db,checkpoint,signal),/变化/u)
  assert.deepEqual(reads,[])
})

test('已匹配顺序只允许补查确有记录的剩余主题，列表描述和提示也不再索取已知顺序',async()=>{
  const input={...turn,text:'按习惯整理订单清单，甲17盒，乙29盒。'}
  const available=await remainingTopics({async availableTopics(_scope,topics){
    assert.ok(!topics.includes(MemoryTopic.Order))
    assert.ok(topics.includes(MemoryTopic.Statistics))
    return [MemoryTopic.Statistics]
  }},input,[order])
  const q=agentTools(photos,binding,input,undefined,[order],available)
  assert.deepEqual(q.memoryAccess()?.topics,['statistics'])
  const context={memory:q.memoryAccess(),messages:[],access:q.access()}
  const result=await completeChat(key,input.text,[order.ruleText],[],signal,async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.doesNotMatch(JSON.stringify(body),/查 order|order 清单顺序|选择可用的 all/u)
    assert.match(body.tools[0].function.description,/statistics 统计方式/u)
    const message={role:'assistant',content:null,tool_calls:[call('list',preferenceList,'{"topic":"statistics"}')]}
    return Response.json({choices:[{finish_reason:'tool_calls',message}]})
  },0,context)
  assert.deepEqual(result.tools?.calls,[{name:preferenceList,id:'list',topic:'statistics'}])
  const duplicate={tool_calls:[call('other',preferenceList,'{"topic":"order"}')]}
  assert.equal(toolRequest(duplicate,key,context),undefined)
  const complete=agentTools(photos,binding,input,undefined,[order],[])
  assert.deepEqual(chatTools(complete.access(),complete.memoryAccess()),[])
  assert.equal(toolRequest(duplicate,key,{...context,memory:complete.memoryAccess()}),undefined)
})
