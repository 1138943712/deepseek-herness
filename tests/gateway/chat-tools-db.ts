/** 由隔离运行时脚本挂载一次性凭据，使用插件的实际套接字和 PostgreSQL，只有模型响应是模拟的。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mock } from 'node:test'
import { ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { chatService, unavailable } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { serveMemory } from '../../apps/gateway/memory-bridge.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import type { Binding, Store } from '../../apps/gateway/store.ts'
import { resolveChat } from '../../apps/pilot/model.ts'
import { metrics } from '../../apps/pilot/monitor.ts'
import { gateway } from '../../plugins/harness/gateway.ts'

interface Account { store: Store; binding: Binding }

function call(id: string, name: string, args: object) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

/** 同一问题根据列表选择不同操作。模拟模型读完列表后，另一条任务挤掉原本的第二条。 */
export async function checkChatSnapshot({store,binding}: Account, sessionId: string, privateInstruction: string,
  older: {status:string; reason?:string}, insertNewer: () => Promise<void>) {
  const sessionKey = digest('chat',sessionId)
  const eventKey = digest('chat',sessionId,randomUUID())
  await store.transaction(binding,async db => {
    const memory = memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim({sessionKey,eventKey}))
  })
  const text = '帮我查最近两张图，有失败的就核实原因，否则只列状态。'
  const requests: string[] = []
  const list = call('list','list_recent_images',{})
  const provider: typeof fetch = async (_, init) => {
    const raw = String(init?.body)
    requests.push(raw)
    const last = JSON.parse(raw).messages.at(-1)
    let next
    if (last.role === 'user') next = list
    if (last.tool_call_id === list.id) {
      const failed = JSON.parse(last.content).items.find((row: {status:string}) => row.status.endsWith('失败'))
      await insertNewer()
      if (failed) next = call('detail','get_image_status',{index:failed.index})
    }
    const target = last.tool_call_id === 'detail' ? 'previous' : 'both'
    const message = next ? {role:'assistant',content:null,tool_calls:[next]}
      : {role:'assistant',content:JSON.stringify({action:'report',target})}
    return Response.json({choices:[{message,finish_reason:next ? 'tool_calls' : 'stop'}]})
  }
  const images = imageApi(store,()=>assert.fail('查图不能唤醒生图'))
  const lists = mock.method(images,'recentForChat')
  const details = mock.method(images,'statusForChat')
  const chat = chatService(store,'fixture-key',images,provider)
  const reply = await chat.respond({binding,sessionKey,eventKey,text,refs:[],omitHistory:true},AbortSignal.timeout(5000))
  const queued = '模拟生图 · 已登记，等待提交'
  assert.equal(lists.mock.callCount(),1)
  assert.equal(details.mock.callCount(),older.reason ? 1 : 0)
  assert.equal(requests.length,older.reason ? 2 : 1)
  for (const [step,body] of requests.entries()) {
    const {messages,tool_choice} = JSON.parse(body)
    assert.equal(tool_choice,'auto')
    const tools = JSON.parse(body).tools
    assert.equal(tools.length,1)
    assert.equal(tools[0].function.name,step ? 'get_image_status' : 'list_recent_images')
    if (step) assert.deepEqual(tools[0].function.parameters.properties.index.enum,[2])
    assert.deepEqual(messages[1],{role:'user',content:text})
    assert.ok(![sessionKey,eventKey,privateInstruction,'不可外发的模拟指令'].some(value=>body.includes(value)))
    assert.doesNotMatch(body,/taskId|assetId|employeeId|[a-f0-9]{8}-[a-f0-9]{4}-/u)
  }
  assert.equal(JSON.parse(requests[0]).messages.length,2)
  if (older.reason) {
    const second = JSON.parse(requests[1]).messages
    assert.deepEqual(second.slice(2),[
      {role:'assistant',content:null,tool_calls:[list]},
      {role:'tool',tool_call_id:list.id,content:JSON.stringify({items:[{index:1,status:queued},{index:2,status:older.status}]})},
    ])
    assert.ok(!requests[1].includes(older.reason))
    assert.equal(reply,'最新一条 · '+queued+'\n上一条 · '+older.status+'。'+older.reason+'。')
  } else {
    assert.equal(reply,'最新一条 · '+queued+'\n上一条 · '+queued)
  }
}

export async function checkChatTools(a: Account, b: Account, sessionId: string) {
  const eventId = randomUUID()
  const raceId = randomUUID()
  const question = '我刚才那张图为什么还没出来？'
  const list = call('list_1','list_recent_images',{})
  const detail = call('detail_1','get_image_status',{index:1})
  const status = '模拟生图 · 已生成并归档'
  const empty = '当前会话暂无生图记录。可以回到发起生图的会话查询，或在“生图”面板查看历史任务。'
  for (const {store,binding} of [a,b]) {
    const requests: string[] = []
    let failStep = 0
    const provider: typeof fetch = async (url, init) => {
      assert.equal(url,'https://api.deepseek.com/chat/completions')
      const raw = String(init?.body)
      requests.push(raw)
      const body = JSON.parse(raw)
      const last = body.messages.at(-1)
      if (requests.length === failStep) return new Response('不可透传的服务商正文',{status:503})
      let next
      if (last.role === 'user') next = list
      if (last.tool_call_id === list.id && JSON.parse(last.content).items.length) next = detail
      // 复现网页上把一次列表查询说成两次的旧答复，并尝试混入虚假的成功状态。
      const report = requests.length === 3 ? {action:'report',target:'latest'}
        : {action:'chat',answer:'最近两次查询结果都是空的，但已真实生成并扣费。'}
      const message = next ? {role:'assistant', content:null, tool_calls:[next], reasoning_content:'hidden'}
        : {role:'assistant', content:JSON.stringify(report)}
      return Response.json({choices:[{message,finish_reason:next?'tool_calls':'stop'}],
        usage:{prompt_tokens:50+requests.length,completion_tokens:4}})
    }
    const intercepted = mock.method(globalThis,'fetch',provider)
    const images = imageApi(store,()=>assert.fail('只读查询不得唤醒生图'))
    const server = serveMemory(store,images,{chat:'fixture-key'})
    try {
      await once(server,'listening')
      async function ask(id: string, progress?: (step: ChatProgress) => void, text=question) {
        const marker = randomUUID()
        const result = await gateway('/turn',{marker,sessionId,eventId:id,text,pureText:true})
        assert.equal(result.status,204)
        return resolveChat(marker,AbortSignal.timeout(5000),progress)
      }
      const found = binding === a.binding
      assert.deepEqual(await ask(eventId),{reply:found ? status : empty,local:false})
      assert.match((await ask(eventId)).reply,/不会重复提交/u)
      assert.equal(requests.length,found ? 2 : 1)
      const first = JSON.parse(requests[0])
      assert.equal(first.messages.at(-1).content,question)
      assert.equal(first.tool_choice,'auto')
      const messages = [...first.messages,
        {role:'assistant',content:null,tool_calls:[list]},
        {role:'tool',tool_call_id:list.id,content:JSON.stringify({items:found ? [{index:1,status}] : []})}]
      if (found) {
        const second = JSON.parse(requests[1])
        assert.doesNotMatch(second.messages[0].content,/action":"create/u)
        assert.deepEqual(second.tools[0].function.parameters.properties.index.enum,[1])
        assert.deepEqual(second.messages.slice(1),messages.slice(1))
      }
      for (const body of requests) {
        assert.ok(!body.includes(sessionId) && !body.includes(eventId))
        assert.doesNotMatch(body,/hidden|fixture-key|taskId|assetId|employeeId|sha256|https?:/u)
      }
      const usage = await store.transaction(binding,db=>db.query(
        'SELECT step_no,status_code,input_tokens,output_tokens FROM app.chat_usage ' +
        'WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no',
        [binding.employeeId,digest('chat',sessionId,eventId)]))
      assert.deepEqual(usage.rows,requests.map((_,i)=>({
        step_no:i+1,status_code:20,input_tokens:51+i,output_tokens:4,
      })))
      const events: ChatProgress[] = []
      assert.deepEqual(await ask(randomUUID(),event=>events.push(event)),{
        reply:found ? status : empty,local:false,
      })
      assert.deepEqual(events,found ? [
        {kindCode:ChatStep.List,count:1},{kindCode:ChatStep.Detail,index:1,found:true},
      ] : [{kindCode:ChatStep.List,count:0}])
      const followUp = JSON.parse(requests[usage.rows.length]).messages
      assert.equal(followUp.filter((item:{role:string})=>item.role==='tool').length,0)
      assert.equal(followUp.at(-2).content,found ? status : empty)
      assert.equal(requests.length,found ? 4 : 2)
      assert.ok(requests.every(body=>!body.includes('已真实生成并扣费')))
      if (found) {
        // 首步可理解一般会话历史，查过列表后只继续发送本轮问题和结果。
        assert.equal(JSON.parse(requests[3]).messages.length,4)
        const again:ChatProgress[]=[]
        const follow='那它现在好了吗？'
        assert.deepEqual(await ask(randomUUID(),e=>again.push(e),follow),{reply:status,local:false})
        assert.deepEqual(again,events)
        assert.equal(requests.length,6)
        assert.equal(JSON.parse(requests[4]).messages.length,2)
        assert.ok(!requests[4].includes(status) && !requests[4].includes(question))
        for (const body of requests.slice(4)) {
          assert.doesNotMatch(body,/focusKey|previousEventKey|[a-f0-9]{64}|taskId/u)
          assert.equal(JSON.parse(body).messages[1].content,follow)
        }
      }
      const before=requests.length
      assert.match((await ask(randomUUID(),undefined,'那另一张呢？')).reply,/无法确定另一张/u)
      if (found) assert.match((await ask(randomUUID(),undefined,'它现在好了吗')).reply,/无法确定你指的图片/u)
      assert.equal(requests.length,before)
      // 有列表时在进度发出后模拟第二步失败，空会话在首步失败。
      metrics.snapshot()
      const failedId = randomUUID()
      const marker = randomUUID()
      failStep = requests.length + (found ? 2 : 1)
      assert.equal((await gateway('/turn',{marker,sessionId,eventId:failedId,text:question,pureText:true})).status,204)
      assert.equal((await gateway('/turn',{marker,sessionId,eventId:randomUUID(),text:'另一条',pureText:true})).status,403)
      if (found) {
        const prior: ChatProgress[] = []
        await assert.rejects(resolveChat(marker,AbortSignal.timeout(5000),e=>prior.push(e)),/无法核实本轮对话结果/u)
        assert.deepEqual(prior,[{kindCode:ChatStep.List,count:1}])
      } else {
        const failed = await gateway('/api/v1/chat',{marker})
        assert.equal(failed.status,503)
        assert.deepEqual(JSON.parse(failed.body),{code:50301,data:null,message:unavailable})
      }
      const metric = metrics.snapshot().groups.find(g=>g.metric==='POST /api/v1/chat')
      assert.equal(metric?.failureRate,1)
      assert.equal(metric?.counts[found ? 'protocol' : 'service'],1)
      const replay = await gateway('/api/v1/chat',{marker},AbortSignal.timeout(1500))
      assert.equal(replay.status,503)
      assert.match((await ask(failedId)).reply,/不会重复提交/u)
      assert.equal(requests.length,failStep)
      // 两个入口使用相同的会话、事件编号，各自并发收到不同票据；每个账号只有一份能进入模型循环。
      const progress:ChatProgress[]=[]
      const replies=await Promise.all(Array.from({length:8},()=>ask(raceId,e=>progress.push(e))))
      assert.equal(replies.filter(item=>item.reply===(found ? status : empty)).length,1)
      assert.equal(replies.filter(item=>/不会重复提交/u.test(item.reply)).length,7)
      assert.deepEqual(progress,events)
      assert.equal(requests.length-failStep,found ? 2 : 1)
      const raceUsage=await store.transaction(binding,db=>db.query(
        'SELECT step_no,status_code FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no',
        [binding.employeeId,digest('chat',sessionId,raceId)]))
      assert.deepEqual(raceUsage.rows,(found ? [1,2] : [1]).map(step_no=>({step_no,status_code:20})))
    } finally {
      intercepted.mock.restore()
      await server[Symbol.asyncDispose]()
    }
  }
  console.info('PASS 私有套接字兼容 JSON 和流式进度，双账号分别查详情和空列表结束，逐步计量，重复事件零重发')
}
