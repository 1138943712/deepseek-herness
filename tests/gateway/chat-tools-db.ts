/** 由隔离运行时脚本挂载一次性凭据，使用插件的实际套接字和 PostgreSQL，只有模型响应是模拟的。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mock } from 'node:test'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { serveMemory } from '../../apps/gateway/memory-bridge.ts'
import { digest } from '../../apps/gateway/memory-store.ts'
import type { Binding, Store } from '../../apps/gateway/store.ts'
import { resolveChat } from '../../apps/pilot/model.ts'
import { gateway } from '../../plugins/harness/gateway.ts'

interface Account { store: Store; binding: Binding }

function call(id: string, name: string, args: object) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

export async function checkChatTools(a: Account, b: Account, sessionId: string) {
  const eventId = randomUUID()
  const question = '我刚才那张图为什么还没出来？'
  const list = call('list_1','list_recent_images',{})
  const detail = call('detail_1','get_image_status',{index:1})
  const status = '模拟生图 · 已生成并归档'
  const empty = '当前会话暂无生图记录。可以回到发起生图的会话查询，或在“生图”面板查看历史任务。'
  for (const {store,binding} of [a,b]) {
    const requests: string[] = []
    const provider: typeof fetch = async (url, init) => {
      assert.equal(url,'https://api.deepseek.com/chat/completions')
      const raw = String(init?.body)
      requests.push(raw)
      const body = JSON.parse(raw)
      const last = body.messages.at(-1)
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
      async function ask(id: string) {
        const marker = randomUUID()
        const result = await gateway('/turn',{marker,sessionId,eventId:id,text:question,pureText:true})
        assert.equal(result.status,204)
        return resolveChat(marker,AbortSignal.timeout(5000))
      }
      const found = binding === a.binding
      assert.deepEqual(await ask(eventId),{reply:found ? status : empty,local:false})
      assert.match((await ask(eventId)).reply,/不会重复提交/u)
      assert.equal(requests.length,found ? 3 : 1)
      const first = JSON.parse(requests[0])
      assert.equal(first.messages.at(-1).content,question)
      assert.equal(first.tool_choice,'auto')
      const messages = [...first.messages,
        {role:'assistant',content:null,tool_calls:[list]},
        {role:'tool',tool_call_id:list.id,content:JSON.stringify({items:found ? [{index:1,status}] : []})}]
      if (found) {
        const second = JSON.parse(requests[1])
        assert.doesNotMatch(second.messages[0].content,/action":"create/u)
        assert.deepEqual(second.messages.slice(1),messages.slice(1))
        assert.deepEqual(JSON.parse(requests[2]).messages,[...second.messages,
          {role:'assistant',content:null,tool_calls:[detail]},
          {role:'tool',tool_call_id:detail.id,content:JSON.stringify({index:1,status})}])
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
      assert.deepEqual(await ask(randomUUID()),{
        reply:found ? status : empty,local:false,
      })
      const followUp = JSON.parse(requests[usage.rows.length]).messages
      assert.equal(followUp.filter((item:{role:string})=>item.role==='tool').length,0)
      assert.equal(followUp.at(-2).content,found ? status : empty)
      assert.equal(requests.length,found ? 6 : 2)
      assert.ok(requests.every(body=>!body.includes('已真实生成并扣费')))
    } finally {
      intercepted.mock.restore()
      await server[Symbol.asyncDispose]()
    }
  }
  console.info('PASS 普通对话按两个账号的列表结果分别继续查详情和直接结束，逐步计量，重复事件零重发')
}
