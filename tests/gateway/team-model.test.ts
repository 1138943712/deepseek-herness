import assert from 'node:assert/strict'
import test from 'node:test'
import { assignTeam, reviewTeam, runSpecialist, type TeamModelOptions } from '../../apps/gateway/team-model.ts'
import { modelStep } from '../../apps/gateway/deepseek-chat.ts'
import { runTaskTool, taskPlan } from '../../apps/gateway/task-tools.ts'
import { validateTaskAnswer } from '../../apps/gateway/task-validation.ts'

const key='mock-team-no-network'
const usage={inputTokens:31,outputTokens:7}
const tasks=['aggregate_data','generate_table'] as const
const input={rows:[{label:'甲样本',quantity:'17',unit:'盒'},{label:'乙样本',quantity:'29',unit:'盒'}]}
const text='生成表格'
const draft=validateTaskAnswer(text,input,'').answer
const results=tasks.map(name=>({name,data:runTaskTool(name,input,text)}))
const report={results,draft}

function options(request:typeof fetch,signal=new AbortController().signal):TeamModelOptions {
  return {key,request,signal,maxTokens:513,requestTimeoutMs:1000}
}
function reply(message:object,reason='stop') {
  return Response.json({choices:[{message:{role:'assistant',...message},finish_reason:reason}],
    usage:{prompt_tokens:usage.inputTokens,completion_tokens:usage.outputTokens}})
}
const stop=(value:unknown)=>reply({content:JSON.stringify(value)})
const call=(name:string,args:object={},id='call_1')=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
const tools=(...calls:object[])=>reply({content:null,tool_calls:calls},'tool_calls')

test('调度、专业、复核独立请求，只有复核接收结果，无跨角色正文、历史或权限',async()=>{
  const bodies:string[]=[]
  const env={
    ...options(async(_,init)=>{
      const raw=String(init?.body)
      bodies.push(raw)
      const body=JSON.parse(raw)
      if(body.tools) return tools(call(body.tools[0].function.name))
      return bodies.length===1?stop({tasks:[...tasks].reverse()}):stop({answer:draft})
    }),
    text:'原始员工消息',history:['其他会话'],sessionKey:'会话编号',employeeId:'员工编号',
  }
  assert.deepEqual(await assignTeam(env,tasks),{...usage,value:['generate_table','aggregate_data']})
  const specialists=await Promise.all(tasks.map(name=>runSpecialist(env,name)))
  assert.deepEqual(specialists,tasks.map(name=>({...usage,value:{name,id:'call_1'}})))
  assert.deepEqual(await reviewTeam(env,{...report}),{...usage,value:draft})
  assert.equal(bodies.length,4)
  for(const [i,raw] of bodies.entries()) {
    const body=JSON.parse(raw)
    assert.equal(body.max_tokens,513)
    assert.equal(body.stream,false)
    assert.deepEqual(body.messages.map((m:{role:string})=>m.role),['system','user'])
    assert.doesNotMatch(raw,/原始员工消息|其他会话|会话编号|员工编号|mock-team-no-network|call_1|图像|personal_preferences|get_task_context/u)
    if(i<3) assert.doesNotMatch(raw,/甲样本|乙样本|17盒|29盒/u)
    const user=JSON.parse(body.messages[1].content)
    if(i===0 || i===3) {
      assert.equal(body.tools,undefined)
      assert.equal(body.tool_choice,'none')
      assert.deepEqual(body.response_format,{type:'json_object'})
      assert.deepEqual(user,i===0?{tasks}:report)
    } else {
      const name=tasks[i-1]
      assert.deepEqual(user,{task:name})
      assert.deepEqual(body.tool_choice,{type:'function',function:{name}})
      assert.equal(body.temperature,0)
      assert.equal(body.response_format,undefined)
      assert.equal(body.tools.length,1)
      assert.equal(body.tools[0].function.name,name)
      assert.deepEqual(body.tools[0].function.parameters,{type:'object',properties:{},additionalProperties:false})
      assert.ok(!raw.includes(tasks[2-i]))
    }
  }
})

test('协作专用指定调用只接受网关唯一注册的工具，不得在无工具或多工具时外发',async()=>{
  const tool={type:'function',function:{name:'find_duplicates'}}
  for(const registered of [[],[tool,tool],[{...tool,type:'unknown'}],[{type:'function',function:{name:' '}}]]) {
    const result=await modelStep(key,[],undefined,registered,new AbortController().signal,
      async()=>assert.fail('不得发送'),false,500,1000,true)
    assert.equal(result.msg,undefined)
  }
})

test('调度只接受完整排列，拒绝增减、重复键、错误结束信号和伪造工具',async()=>{
  for(const response of [
    stop({tasks:['aggregate_data']}),stop({tasks:[...tasks,'sort_filter']}),stop({tasks:['aggregate_data','aggregate_data']}),
    stop({tasks:['get_task_context','aggregate_data']}),stop({tasks,scope:'all'}),stop({tasks:null}),
    reply({content:'{"tasks":[],"tasks":["aggregate_data","generate_table"]}'}),
    reply({content:JSON.stringify({tasks})},'length'),reply({content:'不是 JSON'}),
    tools(call('aggregate_data')),reply({content:JSON.stringify({tasks}),tool_calls:[call('generate_image')]}),
  ]) {
    const result=await assignTeam(options(async()=>response),tasks)
    assert.ok(result.failure)
    assert.equal(result.value,undefined)
    assert.equal(result.inputTokens,usage.inputTokens)
  }
})

test('复核接收分组、对比、排序、查重和表格的实际结果，保留空单位、缺项和零值',async()=>{
  const row={label:'丙',quantity:'0',unit:'',group:'一组'}
  const data={rows:[row,row],compare:[row,{...row,quantity:'3.5',label:'丁',group:'二组'}]}
  const question='按分组统计平均和占比，查重，比较两组，降序生成表格'
  const names=taskPlan(question,data).filter(name=>name!=='get_task_context' && name!=='validate_result')
  assert.deepEqual(names,['find_duplicates','sort_filter','compare_data','aggregate_data','generate_table'])
  const evidence=names.map(name=>({name,data:runTaskTool(name,data,question)}))
  const answer=validateTaskAnswer(question,data,'').answer
  assert.match(answer,/缺项/u)
  const args={draft:answer,results:evidence.map(item=>({...item,callId:'内部调用号'})),history:'不应外发'}
  let user:unknown
  const env=options(async(_,init)=>{
    user=JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    return stop({answer})
  })
  assert.deepEqual(await reviewTeam(env,args),{...usage,value:answer})
  assert.deepEqual(user,{results:evidence,draft:answer})
})

test('两轮同时复核互不带入对方清单，模型只返回草案，由网关独立纠正错误结果',async()=>{
  const requests:string[]=[]
  const gate=Promise.withResolvers<void>()
  const reviews=['甲店','乙店'].map(async(label,i)=>{
    const source={rows:[{label,quantity:String(i+3),unit:'盒'}]}
    const note=validateTaskAnswer(text,source,'').answer
    const materials=tasks.map(name=>({name,data:runTaskTool(name,source,text)}))
    const env=options(async(_,init)=>{
      requests[i]=String(init?.body)
      await gate.promise
      return stop({answer:'错报: 777 盒，"已确认"'})
    })
    const result=await reviewTeam(env,{results:materials,draft:note})
    assert.ok(result.value)
    assert.deepEqual(validateTaskAnswer(text,source,result.value),{answer:note,corrected:true,verified:true})
  })
  gate.resolve()
  await Promise.all(reviews)
  assert.match(requests[0],/甲店/u)
  assert.doesNotMatch(requests[0],/乙店/u)
  assert.match(requests[1],/乙店/u)
  assert.doesNotMatch(requests[1],/甲店/u)
})

test('专业智能体只接受一项空参原生调用，越权、敏感标记和截断不执行',async()=>{
  const allowed='aggregate_data'
  for(const name of ['generate_image','get_task_context','list_personal_preferences','sort_filter']) {
    const result=await runSpecialist(options(async()=>tools(call(name))),allowed)
    assert.deepEqual(result,{...usage,failure:'forbidden',diagnostic:'wrong_tool'})
  }
  for(const response of [
    tools(call(allowed,{employeeId:'101'})),tools(call(allowed,{rows:[]})),tools(call(allowed),call(allowed,{},'b')),
    tools(call(allowed),call('generate_image',{},'b')),tools(call(allowed,{},key)),tools(call(allowed,{},'sk-fakesecret000')),
    stop({name:allowed}),reply({tool_calls:[call(allowed)]},'stop'),reply({tool_calls:[call(allowed)]},'length'),
    reply({content:'密码=合成标记',tool_calls:[call(allowed)]},'tool_calls'),
  ]) {
    const result=await runSpecialist(options(async()=>response),allowed)
    assert.ok(result.failure)
    assert.equal(result.value,undefined)
    assert.doesNotMatch(JSON.stringify(result),/合成标记|sk-fake|mock-team/u)
  }
})

test('专业分支的错误只保留本次用量、原类别和固定原因，不传回请求或参数',async()=>{
  const name=tasks[0]
  const ref=call(name)
  const raw=(args:unknown)=>tools({...ref,function:{name,arguments:args}})
  const cases:[Response,string,string][]=[
    [tools(),'invalid_arguments','malformed_call'],
    [tools({...ref,index:1}),'invalid_arguments','malformed_call'],
    [tools({...ref,id:'id with spaces'}),'invalid_arguments','malformed_call'],
    [raw('{'),'invalid_arguments','malformed_call'],
    [raw('[]'),'invalid_arguments','malformed_call'],
    [raw(null),'invalid_arguments','malformed_call'],
    [raw('{}{}'),'invalid_arguments','malformed_call'],
    [raw('{"正文":"合成私有标记"}'),'invalid_arguments','nonempty_args'],
    [raw('{"两个字段":1,"列表":[2]}'),'invalid_arguments','nonempty_args'],
    [tools(ref,ref),'invalid_arguments','duplicate_call'],
    [tools(ref,call(name,{},'other')),'invalid_arguments','duplicate_call'],
    [tools(ref,call('sort_filter',{},'other')),'forbidden','multiple_calls'],
    [tools(ref,call('generate_image')),'forbidden','duplicate_call'],
    [tools(call('private_tool_name')),'forbidden','wrong_tool'],
    [tools(call(name,{},'sk-fakesecret000')),'forbidden','malformed_call'],
    [reply({tool_calls:[ref]},'length'),'invalid_output','bad_reply'],
    [reply({content:'私有诊断文本',tool_calls:[ref]},'tool_calls'),'invalid_output','malformed_call'],
  ]
  for(const [response,failure,diagnostic] of cases) {
    let n=0
    const result=await runSpecialist(options(async()=>{n++;return response}),name)
    assert.deepEqual(result,{...usage,failure,diagnostic})
    assert.equal(n,1)
  }
})

test('清单分派组合、结构化 JSON、非法工具调用各自保留可区分的诊断',async()=>{
  for(const order of [tasks.slice(1),[...tasks,'sort_filter'],[tasks[0],tasks[0]],['sort_filter',tasks[0]]]) {
    const result=await assignTeam(options(async()=>stop({tasks:order})),tasks)
    assert.equal(result.diagnostic,'bad_assignment')
    assert.ok(result.failure)
  }
  for(const response of [stop({tasks:null}),reply({content:'不合规'}),reply({content:'{"tasks":[],"tasks":[]}'})])
    assert.deepEqual(await assignTeam(options(async()=>response),tasks),{...usage,failure:'invalid_output',diagnostic:'bad_reply'})
  assert.deepEqual(await reviewTeam(options(async()=>reply({content:'{"answer":"密钥=测试值"}'})),report),
    {...usage,failure:'invalid_output',diagnostic:'bad_reply'})
  assert.deepEqual(await reviewTeam(options(async()=>tools(call('generate_image'))),report),
    {...usage,failure:'forbidden',diagnostic:'wrong_tool'})
})

test('复核只接受唯一 answer 字段，拒绝混入动作、敏感答复和未正常结束',async()=>{
  for(const response of [
    stop({answer:' '}),stop({answer:1}),stop({answer:draft,action:'chat'}),stop({answer:'密码=合成标记'}),
    reply({content:'{"answer":"原稿","answer":"改写"}'}),reply({content:'{"answer":"\\u5bc6码=合成标记"}'}),
    reply({content:JSON.stringify({answer:draft})},'length'),tools(call('generate_table')),
    reply({content:JSON.stringify({answer:draft}),tool_calls:[call('aggregate_data')]}),
  ]) {
    const result=await reviewTeam(options(async()=>response),report)
    assert.ok(result.failure)
    assert.equal(result.value,undefined)
    assert.doesNotMatch(JSON.stringify(result),/合成标记|甲样本/u)
  }
})

test('空任务、越权、敏感信息及超量材料在请求前拦截',async()=>{
  let calls=0
  const env=options(async()=>{calls++;return stop({answer:draft})})
  assert.ok((await assignTeam(env,[])).failure)
  assert.ok((await assignTeam(env,[...tasks,tasks[0]])).failure)
  for(const name of ['get_task_context','validate_result'] as const) {
    assert.equal((await assignTeam(env,[...tasks,name])).failure,'forbidden')
    assert.equal((await runSpecialist(env,name)).failure,'forbidden')
    assert.equal((await reviewTeam(env,{results:[{name,data:input}],draft})).failure,'forbidden')
  }
  for(const change of [
    {results:[]},{results:[...results,results[0]]},{draft:'密码=合成标记'},{draft:key},{draft:'样'.repeat(65536)},
    {results:[{name:tasks[0],data:{employeeId:'synthetic-101'}}]},
    {results:[{name:tasks[0],data:input}]},
    {results:[{name:tasks[0],data:{count:1,totals:[{employeeId:'synthetic-101'}]}}]},
    {results:[{name:tasks[1],data:{table:'凭据密码=合成标记'}}]},
    {results:[{name:tasks[1],data:{table:'样'.repeat(65536)}}]},
  ]) assert.ok((await reviewTeam(env,{...report,...change})).failure)
  assert.equal(calls,0)
})

test('未知回执、失败、超时和取消均不重发，保留实际用量且不返回异常正文',async()=>{
  const cases:[typeof fetch,string,string?][]=[
    [async()=>new Response('',{status:503}),'unavailable'],
    [async()=>new Response('截断的原始回执'),'unconfirmed','bad_reply'],
    [async()=>new Response(null,{status:200}),'unconfirmed'],
    [async()=>{throw new SyntaxError('网络栈错误合成标记')},'unconfirmed'],
    [async()=>{throw Error('网络失败含敏感内容')},'unconfirmed'],
    [async()=>{throw new DOMException('模拟超时','TimeoutError')},'timeout'],
  ]
  for(const [request,failure,diagnostic] of cases) {
    let calls=0
    const env=options(async(...args)=>{calls++;return request(...args)})
    assert.deepEqual(await assignTeam(env,tasks),{inputTokens:null,outputTokens:null,failure,...diagnostic?{diagnostic}:{}})
    assert.equal(calls,1)
  }
  const malformed=Response.json({choices:[],usage:{prompt_tokens:0,completion_tokens:9}})
  assert.deepEqual(await runSpecialist(options(async()=>malformed),tasks[0]),
    {inputTokens:0,outputTokens:9,failure:'unconfirmed',diagnostic:'bad_reply'})
  let calls=0
  const controller=new AbortController()
  const env=options(async()=>{calls++;controller.abort();return stop({answer:draft})},controller.signal)
  assert.deepEqual(await reviewTeam(env,report),{...usage,value:draft})
  assert.equal((await assignTeam(env,tasks)).failure,'cancelled')
  assert.equal(calls,1)
})
