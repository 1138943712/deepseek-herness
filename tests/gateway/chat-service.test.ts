import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createModelServer } from '../../apps/pilot/model.ts'
import { localNotice, recentChat, type Turn } from '../../apps/gateway/chat-service.ts'
import { portal } from '../../apps/gateway/portal.ts'
import { ChatStep } from '../../packages/contracts/chat-progress.ts'

const turn:Turn = {
  binding:{employeeId:'101', version:1}, sessionKey:'same', eventKey:'first',
  refs:[], text:'例题', omitHistory:false,
}

test('两员工、授权变更和不同会话不共享上下文，临时排除不回灌，版本变化和到期失效', () => {
  let time = 0
  const cache = recentChat(() => time)
  cache.add(turn,'current','A')
  for (const other of [
    {...turn,binding:{employeeId:'102',version:1}}, {...turn,binding:{employeeId:'101',version:2}},
    {...turn,sessionKey:'other'}, {...turn,omitHistory:true},
  ]) assert.deepEqual(cache.get(other,'current'),[])
  cache.add({...turn,omitHistory:true},'current','临时')
  assert.deepEqual(cache.get(turn,'current'),[{question:turn.text, answer:'A'}])
  assert.deepEqual(cache.get(turn,'withdrawn'),[])
  assert.deepEqual(cache.get(turn,'current'),[])
  for (let i=0;i<7;i++) cache.add(turn,'new',String(i))
  assert.deepEqual(cache.get(turn,'new').map(x=>x.answer),['1','2','3','4','5','6'])
  time += 30 * 60_000
  cache.sweep()
  assert.deepEqual(cache.get(turn,'new'),[])
})

test('工作区标签对应配置，非纯文本、空输入、凭据在记忆使用和计费前拦截', () => {
  assert.match(portal(),/liveChat \? 'DeepSeek · deepseek-flash' : '本地模拟对话'/)
  assert.doesNotMatch(portal(),/pilot-[ab]/)
  assert.ok(localNotice('读图',false,'synthetic'))
  assert.ok(localNotice('',true,'synthetic'))
  assert.ok(localNotice('请整理水杯主图清单。密码是测试',true,'synthetic'))
  assert.equal(localNotice('请整理水杯主图清单',true,'synthetic'),undefined)
})

test('追问只匹配紧邻的本人成功消息，账户、临时排除、修订及到期切断引用',()=>{
  let time=0
  const cache=recentChat(()=>time)
  const focus={current:'one',other:'two'}
  const next={...turn,eventKey:'next',previousEventKey:turn.eventKey}
  cache.add(turn,'active','回答',focus)
  assert.deepEqual(cache.previous(next,'active'),focus)
  assert.deepEqual(cache.get(next,'active'),[{question:turn.text,answer:'回答'}])
  for(const other of [{...next,previousEventKey:'skipped'},{...next,sessionKey:'new'},
    {...next,binding:{employeeId:'102',version:1}},{...next,binding:{employeeId:'101',version:2}},
    {...next,omitHistory:true}]) assert.equal(cache.previous(other,'active'),undefined)
  assert.equal(cache.previous(next,'withdrawn'),undefined)
  cache.add(turn,'active','回答',focus)
  cache.add(next,'active','无关话题')
  assert.equal(cache.previous(next,'active'),undefined)
  cache.add(turn,'active','回答',focus)
  time+=1800000
  assert.equal(cache.previous(next,'active'),undefined)
})

const marker = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
async function postChat(server: ReturnType<typeof createModelServer>,ready=false) {
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const probe = {type:'function',function:{name:'enterprise_probe'}}
  const messages = [
    {role:'system',content:'private'},
    {role:'user',content:'<system-reminder>Current runtime context: none. PILOT_RULE_OK PILOT_MEMORY_'+marker+(ready?' PILOT_IMAGE_READY':'')+'</system-reminder>'},
    {role:'user',content:'private'},
    {role:'assistant',tool_calls:[{id:'one',...probe}]},
    {role:'tool',tool_call_id:'one',content:ready?JSON.stringify({
      status:'PILOT_TOOL_OK',source:'user',imageCount:0,fileCount:0,imageReady:true}):'private'},
  ]
  return fetch('http://127.0.0.1:'+address.port+'/v1/chat/completions',{
    method:'POST',body:JSON.stringify({messages,tools:ready?[probe,{type:'function',function:{name:'enterprise_generate_image'}}]:[probe]}),signal:AbortSignal.timeout(5000)})
}

test('工作区只传当轮标识，真实答复按纯文本返回，网关错误不回显、不切回模拟', async () => {
  const seen:string[] = []
  const server = createModelServer(undefined, async (id) => {
    seen.push(id)
    if (seen.length > 1) throw Error('private')
    return {reply:'只展示文字 enterprise_generate_image', local:false}
  })
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    for (const expected of [/只展示文字 enterprise_generate_image/u,/不会自动重发/u]) {
      const res = await postChat(server)
      const body = await res.text()
      assert.match(body,expected)
      assert.doesNotMatch(body,/本地模拟|private|tool_calls|PILOT_|查询生图记录|次工具/u)
      assert.match(body,/finish_reason":"stop"/u)
    }
    assert.deepEqual(seen,[marker,marker])
  } finally {
    if (server.listening) await server[Symbol.asyncDispose]()
  }
})

test('工作区先显示实查步骤，再在同一条回答中汇总次数，断流不误报完成', async () => {
  const ready = Promise.withResolvers<void>()
  let calls = 0
  const server = createModelServer(undefined,async (_,signal,progress)=>{
    calls++
    assert.ok(progress)
    progress({kindCode:ChatStep.List,count:2})
    await ready.promise
    signal.throwIfAborted()
    progress({kindCode:ChatStep.Detail,index:2,found:calls === 1})
    if (calls > 1) throw Error('private')
    return {reply:'已归档',local:false}
  })
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    for (const complete of [true,false]) {
      const response = await postChat(server)
      const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
      assert.ok(reader)
      let raw = ''
      while (!raw.includes('\n\n')) {
        const first = await reader.read()
        assert.ok(!first.done)
        raw += first.value
      }
      if (complete) {
        assert.match(raw,/查询生图记录.*找到 2 条/u)
        assert.doesNotMatch(raw,/已归档|详情|DONE/u)
        ready.resolve()
      }
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        raw += chunk.value
      }
      assert.doesNotMatch(raw,/private|PILOT_|tool_calls|reasoning_content/u)
      const frames = raw.trim().split('\n\n')
      assert.equal(frames.pop(),'data: [DONE]')
      const chunks = frames.map(frame=>JSON.parse(frame.slice(6)))
      assert.equal(new Set(chunks.map(chunk=>chunk.id)).size,1)
      const choices = chunks.map(chunk=>chunk.choices[0])
      assert.deepEqual(choices.flatMap(({delta})=>delta.role ? [delta.role] : []),['assistant'])
      assert.equal(choices.at(-1).finish_reason,'stop')
      const answer = choices.map(({delta})=>delta.content).join('')
      assert.match(answer,/查询生图记录.*找到 2 条.*核对上一条详情.*2 次工具/su)
      if (complete) assert.match(answer,/已查到.*已归档$/su)
      else {
        assert.match(answer,/无法核实.*不会自动重发/su)
        assert.doesNotMatch(answer,/已查到|已归档|查询完成/u)
      }
    }
    assert.equal(calls,2)
  } finally {
    ready.resolve()
    if (server.listening) await server[Symbol.asyncDispose]()
  }
})

test('接收首条进度后取消，工作区同步终止网关等待且不重新请求', async () => {
  let calls = 0
  const stopped = Promise.withResolvers<void>()
  const server = createModelServer(undefined,async (_,signal,progress)=>{
    calls++
    assert.ok(progress)
    progress({kindCode:ChatStep.List,count:1})
    await once(signal,'abort',{signal:AbortSignal.timeout(3000)}).then(()=>stopped.resolve(),stopped.reject)
    throw Error('已取消')
  })
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const response = await postChat(server)
    assert.ok(response.body)
    await response.body.cancel()
    await stopped.promise
    assert.equal(calls,1)
  } finally {
    if (server.listening) await server[Symbol.asyncDispose]()
  }
})

test('即使插件及探针命中快捷指令也先兑换票据，真实网关错误不会回退到旧出图工具',async()=>{
  let count=0
  const server=createModelServer(undefined,async id=>{
    assert.equal(id,marker)
    if(++count===2) throw Error('模拟服务异常')
    return {reply:'工作区处理完毕',local:count===3}
  })
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    for(const expected of [/工作区处理完毕/u,/不会自动重发/u,/enterprise_generate_image/u]){
      const result=await (await postChat(server,true)).text()
      assert.match(result,expected)
      if(count<3) assert.doesNotMatch(result,/tool_calls|enterprise_generate_image/u)
    }
    assert.equal(count,3)
  } finally {
    if(server.listening) await server[Symbol.asyncDispose]()
  }
})
