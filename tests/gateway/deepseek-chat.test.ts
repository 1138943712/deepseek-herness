import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDeepSeek } from '../../apps/gateway/deepseek.ts'
import { blockedChat, completeChat, completeText } from '../../apps/gateway/deepseek-chat.ts'
import { chooseImage, missingImage, selectImage } from '../../apps/gateway/image-intent.ts'
import { toolRequest, type ToolContext } from '../../apps/gateway/chat-tools.ts'

const key = 'synthetic-chat-only'
const signal = new AbortController().signal
const fixture = { role:'assistant', content:'六只杯子', reasoning_content:'hidden' }
const payload = { choices:[{ finish_reason:'stop', message:fixture }], usage:{ prompt_tokens:52, completion_tokens:4 } }

test('质检可单次指定零温度，普通请求继续使用服务商默认值且不开工具',async()=>{
  const bodies:Record<string,unknown>[]=[]
  const request:typeof fetch=async(_,init)=>{
    bodies.push(JSON.parse(String(init?.body)))
    return Response.json(payload)
  }
  const messages=[{role:'user',content:'核对商品外形'}]
  const result=await completeText(key,messages,signal,request,true,256,{temperature:0})
  assert.deepEqual(await completeText(key,messages,signal,request,true,256),result)
  assert.equal(bodies.length,2)
  const [review,normal]=bodies
  assert.equal(Object.hasOwn(normal,'temperature'),false)
  assert.equal(review.tool_choice,'none')
  assert.equal(review.tools,undefined)
  assert.deepEqual(review.response_format,{type:'json_object'})
  assert.deepEqual(review,{...normal,temperature:0})
})

test('首轮只开放列表，禁止同批猜测详情或伪造参数，允许后续同批核对两个不同序号',async () => {
  const list = {id:'call_0',type:'function',function:{name:'list_recent_images',arguments:'{}'}}
  const status = {id:'call_1',type:'function',function:{name:'get_image_status',arguments:'{"index":1}'}}
  const calls = [{...list,index:0}]
  const first: ToolContext = {messages:[],access:'list'}
  const message = {role:'assistant',content:null,reasoning_content:'hidden',tool_calls:calls}
  const reply = await completeChat(key,'查一下图片进度',[],[],signal,async (_,opts)=>{
    const body = JSON.parse(String(opts?.body))
    assert.equal(body.tool_choice,'auto')
    assert.equal(Object.hasOwn(body,'temperature'),false)
    assert.deepEqual(body.tools.map((tool:{function:{name:string}})=>tool.function.name),
      ['list_recent_images'])
    return Response.json({...payload,choices:[{finish_reason:'tool_calls',message}]})
  },1,first)
  assert.deepEqual(reply,{inputTokens:52,outputTokens:4,
    tools:{content:null,calls:[{id:'call_0',name:'list_recent_images'}]}})
  const other = {...status,id:'call_2',function:{...status.function,arguments:'{"index":2}'}}
  const both = {...message,tool_calls:[{...other,index:0},{...status,index:1}]}
  const pending:ToolContext = {messages:[{role:'tool',tool_call_id:list.id,content:'{}'}],access:[1,2]}
  assert.deepEqual(toolRequest(both,key,pending)?.calls,[
    {id:other.id,name:'get_image_status',index:2},{id:status.id,name:'get_image_status',index:1},
  ])
  assert.equal(toolRequest(both,key,{...pending,access:[1]}),undefined)
  assert.equal(toolRequest({...message,tool_calls:[status,{...status,id:'again'}]},key,pending),undefined)
  assert.equal(toolRequest({...message,tool_calls:[{...status,id:list.id}]},key,pending),undefined)
  for (const invalid of [
    [],[list,list],[list,status],[status],[list,status,list],[{...list,index:1}], [{...list,type:'command'}],
    [{...list,id:''}], [{...list,id:key}], [{...list,function:{name:'list_recent_images',arguments:'{"employee":1}'}}],
    [list,{...status,function:{name:'enterprise_generate_image',arguments:'{}'}}],
  ]) assert.equal(toolRequest({...message,tool_calls:invalid},key,first),undefined)
  for (const args of ['{','null','[]','{}','{"index":"1"}','{"index":3}','{"index":1,"taskId":"a"}']) {
    const invalid = {...status,function:{...status.function,arguments:args}}
    assert.equal(toolRequest({...message,tool_calls:[invalid]},key,pending),undefined)
  }
  assert.equal(toolRequest(message,key,pending),undefined)
})

test('工具用尽或达到步骤上限只能结束，拒绝服务商返回的额外调用',async()=>{
  for (const exhausted of [true,false]) {
    const messages:ToolContext['messages'] = Array.from({length:exhausted ? 1 : 4},()=>({
      role:'assistant',content:null,tool_calls:[],
    }))
    const result = await completeChat(key,'查图',[],[],signal,async (_,opts)=>{
      const body = JSON.parse(String(opts?.body))
      assert.equal(body.tool_choice,'none')
      assert.equal(body.tools,undefined)
      assert.equal(body.response_format.type,'json_object')
      const call = {type:'function',id:'unexpected',function:{name:'get_image_status',arguments:'{"index":1}'}}
      return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[call]}}]})
    },1,{messages,access:exhausted?[]:[1]})
    assert.deepEqual(result,{inputTokens:null,outputTokens:null})
  }
})

test('自动选工具前后都可直接回答，损坏的协议和查询后的生图意图均不执行',async () => {
  const question = '刚才的水杯图进度呢？'
  function respond(content: string, queried: boolean) {
    const provider = async () => Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content}}]})
    return completeChat(key,question,[],[],signal,provider,1,queried ? {access:[],messages:[
      {role:'assistant',content:null,tool_calls:[{id:'a',type:'function',function:{name:'list_recent_images',arguments:'{}'}}]},
      {role:'tool',tool_call_id:'a',content:'{"items":[]}'},
    ]} : {access:'list',messages:[]})
  }
  for (const queried of [false,true]) {
    const reply = await respond('暂无记录。',queried)
    assert.equal(reply.answer,queried ? undefined : '暂无记录。')
    assert.deepEqual(reply.report,queried ? {} : undefined)
    for (const content of ['{"action":"chat",','{"action":"delete"}','{"tool_calls":[]}',key]) {
      assert.deepEqual(await respond(content,queried),{inputTokens:null,outputTokens:null})
    }
  }
  const rejected = {inputTokens:null,outputTokens:null}
  for (const target of ['latest','previous','both','clarify']) {
    const content = JSON.stringify({action:'report',target})
    assert.deepEqual(await respond(content,true),{...rejected,report:{target}})
    assert.deepEqual(await respond(content,false),rejected)
  }
  for (const raw of ['{"action":"report","target":"all"}','{"action":"report","target":"latest","status":"已交付"}']) {
    assert.deepEqual(await respond(raw,true),rejected)
  }
  for (const raw of ['已查询两次，已扣费。','{"action":"chat","answer":"已查询两次，已扣费。"}']) {
    assert.deepEqual(await respond(raw,true),{...rejected,report:{}})
  }
  assert.deepEqual(await respond('{"action":"create","description":"水杯图"}',true),
    {inputTokens:null,outputTokens:null})
  assert.equal((await respond('{"action":"create","description":"水杯图"}',false)).image,undefined)
  assert.equal((await respond('{"action":"edit","description":"水杯图"}',false)).image,undefined)
})

test('普通对话仍可回答和澄清，旧 JSON 意图不再有生图执行权', async () => {
  const route = (text: string, value: object) => completeChat(key,text,[],[],signal,async (_,opts)=>{
    const body = JSON.parse(String(opts?.body))
    assert.equal(Object.hasOwn(body,'temperature'),false)
    assert.equal(body.response_format.type,'json_object')
    assert.equal(body.messages.at(-1).content,text)
    assert.equal(body.tool_choice,'none')
    return Response.json({...payload,choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(value)}}]})
  },1)
  const create = {action:'create', description:'飞过冰川的纸飞机'}
  assert.equal((await route('来个飞过冰川的纸飞机',create)).image,undefined)
  const edit = {action:'edit',description:'把背景换成海边'}
  assert.equal((await route(edit.description,edit)).image,undefined)
  assert.equal((await route('这个提示词怎么写？',{action:'chat',answer:'先描述主体'})).answer,'先描述主体')
  for (const text of ['别生成飞过冰川的纸飞机','如何画飞过冰川的纸飞机','画两张飞过冰川的纸飞机',
    '引用“飞过冰川的纸飞机”','下次生成飞过冰川的纸飞机','请画飞过冰川的纸飞机并发送给客户','请画一只猫'])
    assert.equal((await route(text,create)).image,undefined)
  assert.equal((await route(edit.description,{...edit,assetId:'123'})).image,undefined)
  assert.equal((await route(edit.description,{...edit,action:'delete'})).image,undefined)
  assert.equal((await route(edit.description,{...edit,action:'create'})).image,undefined)
  assert.match((await route(edit.description,{action:'clarify',assetId:'9999'})).answer!,/指定要修改/u)
})

test('改图缺少原图或有多张候选时停下，只允许明确指向最近的可用成品',()=>{
  const latest={assetId:'12',sha256:'a'.repeat(64),mode:10}
  const older={...latest,assetId:'13'}
  assert.equal(selectImage('换成海边',[]),missingImage)
  assert.equal(selectImage('换成海边',[latest]),latest)
  assert.equal(selectImage('换成海边',[latest,older]),chooseImage)
  assert.equal(selectImage('把上一张换成海边',[latest,older]),latest)
  assert.equal(selectImage('不要上一张，改第一张',[latest,older]),chooseImage)
  assert.equal(typeof selectImage('上一张换背景',[{...latest,assetId:null},older]),'string')
})

test('旧配置不授权聊天，记忆复核和聊天独立启停，重复字段拒绝', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-keys-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const path = join(dir,'synthetic.env')
  const save = async (fields: string) => {
    await writeFile(path,'DEEPSEEK_API_KEY=' + key + '\n' + fields)
    return readDeepSeek(path)
  }
  const on = 'DEEPSEEK_CHAT_ENABLED=true\n'
  assert.deepEqual(await save('DEEPSEEK_MEMORY_ENABLED=true'),{review:key})
  assert.deepEqual(await save(on+'DEEPSEEK_MEMORY_ENABLED=false'),{chat:key})
  assert.deepEqual(await save(on+'DEEPSEEK_MEMORY_ENABLED=true'),{chat:key,review:key})
  assert.deepEqual(await save(on+on),{})
  assert.deepEqual(await save(on+'DEEPSEEK_MEMORY_ENABLED=TRUE'),{})
})

test('只向固定地址提交本人纯文本、适用规则和安全历史，按 stop 回执核算', async () => {
  let calls = 0
  const answer = await completeChat(key,'一共有多少？',['清单先给汇总'],[
    {question:'三个加三个杯子',answer:'相加即可'}, {question:'cookie: test',answer:'private'},
  ],signal,async (url,opts) => {
    calls++
    assert.equal(url,'https://api.deepseek.com/chat/completions')
    assert.equal(opts?.redirect,'error')
    assert.equal(new Headers(opts?.headers).get('authorization'),'Bearer '+key)
    const body = JSON.parse(String(opts?.body))
    assert.equal(body.model,'deepseek-flash')
    assert.equal(body.tool_choice,'none')
    assert.equal(body.tools,undefined)
    assert.match(body.messages[0].content,/清单先给汇总/)
    assert.deepEqual(body.messages.slice(1),[{role:'user',content:'三个加三个杯子'},
      {role:'assistant',content:'相加即可'},{role:'user',content:'一共有多少？'}])
    assert.ok(!JSON.stringify(body).includes(key))
    return Response.json(payload)
  })
  assert.equal(calls,1)
  assert.deepEqual(answer,{answer:'六只杯子',inputTokens:52,outputTokens:4})
})

test('含凭据、隐私、附件数据和内网路径的输入不外发，取消后不再发起请求',async () => {
  let calls = 0
  const request = async () => { calls++; return Response.json(payload) }
  for (const text of [key,'密钥是测试','Bearer fake','api_key=test','用户 13800000000','test@example.com',
    'file:///example','http://localhost/abc','data:image/png;base64,TEST','/run/secrets/example']) {
    assert.equal(blockedChat(text,key),true)
    assert.equal((await completeChat(key,text,[],[],signal,request)).answer,undefined)
  }
  assert.equal(blockedChat('帮我写一份密码管理规范',key),false)
  await assert.rejects(completeChat(key,'问题',[],[],AbortSignal.abort(),request))
  assert.equal(calls,0)
})

test('拒绝工具调用、空回复、截断、超限和异常响应，无自动重发，缺失用量保留未知',async () => {
  const make = (message:object, finish_reason='stop') => Response.json({choices:[{message,finish_reason}]})
  for (const bad of [make({...fixture,tool_calls:[{}]}),make({...fixture,role:'user'}),
    make({...fixture,content:' '}),make(fixture,'length'),make({...fixture,content:key}),
    make({...fixture,content:'x'.repeat(70000)}),Response.json({error:'private'},{status:429})]) {
    let calls = 0
    const result = await completeChat(key,'问题',[],[],signal,async () => { calls++; return bad })
    assert.equal(calls,1)
    assert.deepEqual(result,{inputTokens:null,outputTokens:null})
  }
  const good = await completeChat(key,'问题',[],[],signal,async () => make(fixture))
  assert.deepEqual(good,{inputTokens:null,outputTokens:null,answer:'六只杯子'})
})
