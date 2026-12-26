import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chatService, unavailable, type Turn } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import type { Binding, Store } from '../../apps/gateway/store.ts'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'

/** 伪造的状态不能出现在页面或后续模型上下文。正常教程仍应正常答复。 */
async function missingEvidence(store: Store, binding: Binding, sessionId: string) {
  const sessionKey = digest('chat',sessionId)
  const images = imageApi(store,()=>assert.fail('只读问题不能唤醒生图'))
  const lesson = '在生图面板查看当前任务。'
  const replies = ['已成功归档并扣费。', JSON.stringify({action:'chat',answer:'因余额不足生成失败。'}),
    JSON.stringify({action:'edit',description:'进度呢？'}),lesson]
  const requests:string[] = []
  const provider:typeof fetch = async (_,options) => {
    requests.push(String(options?.body))
    const message = {role:'assistant',content:replies[requests.length-1]}
    return Response.json({choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:37,completion_tokens:5}})
  }
  const chat = chatService(store,'synthetic-key',images,provider)
  for (const text of ['图好了吗？','最新一张的失败原因','进度呢？','如何查看图片进度？']) {
    const sourceMessageId = randomUUID()
    const eventKey = digest('chat',sessionId,sourceMessageId)
    const turn:Turn = {binding,sessionKey,eventKey,text,refs:[],omitHistory:false,source:{sessionId,sourceMessageId,outputIndex:1}}
    await store.transaction(binding,async db => {
      const memory = memoryStore(db,binding.employeeId,randomUUID())
      await memory.lock()
      assert.ok(await memory.claim(turn))
    })
    const answer = await chat.respond(turn,AbortSignal.timeout(5000))
    if (text.startsWith('如何')) assert.equal(answer,lesson)
    else assert.match(answer,/暂时无法核实/u)
    await store.transaction(binding,async db => {
      const usage = await db.query('SELECT step_no,status_code,input_tokens,output_tokens FROM app.chat_usage ' +
        'WHERE employee_id=$1 AND event_key=$2',[binding.employeeId,eventKey])
      assert.deepEqual(usage.rows,[{step_no:1,status_code:ChatStatus.Completed,input_tokens:37,output_tokens:5}])
      assert.equal((await db.query('SELECT 1 FROM app.image_task WHERE employee_id=$1 AND session_key=$2',
        [binding.employeeId,sessionKey])).rowCount,1)
    })
  }
  assert.equal(requests.length,4)
  for (const body of requests) assert.equal(JSON.parse(body).messages.length,2)
  console.info('PASS 跳过工具的状态直答和改图意图均不执行、不进入历史，只结算一次，普通教程正常')
}

async function beforeList(store:Store,binding:Binding,sessionId:string) {
  const sessionKey = digest('chat',sessionId)
  const images = imageApi(store,()=>assert.fail('不可生成'))
  let reads=0
  const forbidden = async ():Promise<never>=>{reads++;throw Error('不应读取图片')}
  const requests:string[]=[]
  const lesson='可在原会话发送查询消息。'
  const chat=chatService(store,'synthetic-key',{
    ...images,candidates:forbidden,recentForChat:forbidden,statusForChat:forbidden,fromChat:forbidden,
  },async (_,init)=>{
    requests.push(String(init?.body))
    const message={role:'assistant',content:JSON.stringify({action:'chat',answer:lesson})}
    return Response.json({choices:[{finish_reason:'stop',message}]})
  })
  for (const text of ['上一个会话最新图片的详情','查倒数第三张图的进度','不要查我的生图记录，只解释怎么用']) {
    const eventKey=digest('chat',sessionId,randomUUID())
    const turn={binding,eventKey,sessionKey,text,refs:[],omitHistory:false}
    await store.transaction(binding,async db=>assert.ok(await memoryStore(db,binding.employeeId,randomUUID()).claim(turn)))
    const answer=await chat.respond(turn,AbortSignal.timeout(5000),()=>assert.fail('禁止回传数量'))
    if (text.startsWith('不要')) assert.equal(answer,lesson)
    else assert.match(answer,/只能查询当前会话最近两条/u)
  }
  assert.equal(reads,0)
  assert.equal(requests.length,1)
  const body=JSON.parse(requests[0])
  assert.equal(body.tool_choice,'none')
  assert.equal(body.tools,undefined)
  assert.doesNotMatch(requests[0],/本会话近期图片任务数|list_recent_images/u)
}

/** 由一次性隔离库演练调用。每个场景重放同一事件，逐步核对请求及用量。 */
export async function chatFailures(store: Store, binding: Binding, sessionId: string) {
  const sessionKey = digest('chat', sessionId)
  const images = imageApi(store, () => assert.fail('查询不能提交生图'))
  const { Completed, Unconfirmed } = ChatStatus
  for (const {scenario, statuses} of [
    {scenario: '第二步服务错误', statuses: [Completed, Unconfirmed]},
    {scenario: '工具后要求生图', statuses: [Completed, Unconfirmed]},
    {scenario: '更换调用号重复查列表', statuses: [Completed, Unconfirmed]},
    {scenario: '单条详情查完立即结束', statuses: [Completed, Completed]},
    {scenario: '未查列表先查详情', statuses: [Unconfirmed]},
    {scenario: '只有一条却查第二条', statuses: [Completed, Unconfirmed]},
    {scenario: '收到首步回执时取消', statuses: [Completed]},
    {scenario: '读取候选图片时取消', statuses: []},
    {scenario: '列表进度通知时取消', statuses: [Completed]},
    {scenario: '列表进度写入失败', statuses: [Completed]},
    {scenario: '列表返回后绑定版本失效', statuses: [Completed]},
    {scenario: '列表返回后记忆变更', statuses: [Completed]},
  ]) {
    const sourceMessageId = randomUUID()
    const eventKey = digest('chat', sessionId, sourceMessageId)
    const turn: Turn = {
      binding, sessionKey, eventKey, refs: [], omitHistory: false, text: '刚才的水杯图进度呢？',
      source: {sessionId, sourceMessageId, outputIndex: 1},
    }
    await store.transaction(binding, async db => {
      const guard = await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AS isolated")
      assert.equal(guard.rows[0].isolated, true)
      assert.ok(await memoryStore(db,binding.employeeId,randomUUID()).claim(turn))
    })
    const client = new AbortController()
    const choices: string[] = []
    const fakeFetch: typeof fetch = async (_, options) => {
      choices.push(JSON.parse(String(options?.body)).tool_choice)
      const step = choices.length
      const usage = {prompt_tokens: 10 + step, completion_tokens: step}
      if (scenario === '收到首步回执时取消') client.abort()
      if (step === 2 && scenario === '第二步服务错误') return new Response(null, {status: 503})
      if (step === 2 && scenario === '工具后要求生图') {
        const content = JSON.stringify({action: 'create', description: '水杯图'})
        return Response.json({usage, choices: [{finish_reason: 'stop', message: {role: 'assistant', content}}]})
      }
      const outside = scenario === '只有一条却查第二条'
      const detail = scenario === '未查列表先查详情' || (outside || scenario === '单条详情查完立即结束') && step > 1
      const fn = detail ? {name:'get_image_status',arguments:JSON.stringify({index:outside ? 2 : 1})}
        : {name:'list_recent_images',arguments:'{}'}
      const call = {id: 'query_' + step, type:'function', function:fn}
      const message = {role: 'assistant', content: null, tool_calls: [call]}
      return Response.json({usage, choices: [{finish_reason: 'tool_calls', message}]})
    }
    // 在列表进度已交付与下一笔事务之间插入变更，沿用实际 RLS 和记忆事务。
    let delivered = false
    let injected = false
    const guarded:Store = {...store,async transaction(who,run) {
      if (delivered && !injected) {
        injected = true
        if (scenario==='列表返回后绑定版本失效') {
          return store.transaction({...who,version:who.version+1},run)
        }
        if (scenario==='列表返回后记忆变更') {
          await store.transaction(who,async db=>{
            const memory=memoryStore(db,who.employeeId,randomUUID())
            await memory.lock()
            const change={sessionKey,eventKey:digest('change',eventKey)}
            assert.ok(await memory.claim(change))
            const [rule]=analyze('以后清单先给汇总').candidates
            assert.ok(rule.explicit)
            await memory.learn(change,rule)
          })
        }
      }
      return store.transaction(who,run)
    }}
    const chat = chatService(guarded, 'synthetic-key', {
      ...images,
      async candidates(...args) {
        const found = await images.candidates(...args)
        if (scenario === '读取候选图片时取消') client.abort()
        return found
      },
    }, fakeFetch)
    const result = chat.respond(turn, client.signal, () => {
      delivered = true
      if (scenario === '列表进度通知时取消') client.abort()
      if (scenario === '列表进度写入失败') throw Error('工作区连接已关闭')
    })
    if (scenario.endsWith('取消')) await assert.rejects(result, {name:'AbortError'})
    else if (scenario === '列表进度写入失败') await assert.rejects(result, /连接已关闭/u)
    else if (scenario === '单条详情查完立即结束') assert.equal(await result,'模拟生图 · 已生成并归档')
    else if (scenario === '列表返回后绑定版本失效') await assert.rejects(result,{code:Reason.Unauthenticated})
    else if (scenario === '列表返回后记忆变更') assert.match(await result,/记忆已变更/u)
    else await assert.rejects(result, {message:unavailable}, scenario)
    if (scenario.startsWith('列表返回后')) assert.ok(delivered && injected)
    if (statuses.length) assert.match(await chat.respond(turn, new AbortController().signal), /不会重复提交/u)
    assert.deepEqual(choices, statuses.map((_, i) => i === 2 ? 'none' : 'auto'), scenario)
    await store.transaction(binding, async db => {
      const usage = await db.query(`SELECT step_no,status_code,input_tokens,output_tokens FROM app.chat_usage
        WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`, [binding.employeeId,eventKey])
      assert.deepEqual(usage.rows, statuses.map((status_code, i) => {
        const missing = i === 1 && scenario === '第二步服务错误'
        return {step_no: i + 1, status_code, input_tokens: missing ? null : 11 + i, output_tokens: missing ? null : 1 + i}
      }), scenario)
      assert.equal((await db.query('SELECT 1 FROM app.image_task WHERE employee_id=$1 AND session_key=$2',
        [binding.employeeId,sessionKey])).rowCount, 1)
    })
  }
  await missingEvidence(store,binding,sessionId)
  await beforeList(store,binding,sessionId)
  console.info('PASS 动态工具权限、越界与重复调用、取消、查询后生图阻断、服务错误及重放，逐步计量且无新图')
}
