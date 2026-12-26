import assert from 'node:assert/strict'
import test from 'node:test'
import { ChatStep } from '../../packages/contracts/chat-progress.ts'
import { chatTools, imageQueries, toolRequest, type ToolRequest } from '../../apps/gateway/chat-tools.ts'

type Call = ToolRequest['calls'][number]
const list = (id: string): Call => ({ id, name: 'list_recent_images' })
const detail = (id: string, index: 1 | 2): Call => ({ id, name: 'get_image_status', index })
const tasks = [
  { taskId: 'private-a', simulated: true, status: '模拟生图 · 已登记，等待提交' },
  { taskId: 'private-b', simulated: false, status: '真实生图 · 生成中' },
]
const binding = { employeeId: '101', version: 7 }
const session = 'private-session'

function fixture(rows = tasks) {
  const reads: string[] = []
  const queries = imageQueries<null>({
    async recentForChat(_db, who, key) {
      assert.deepEqual([who, key], [binding, session])
      reads.push('list')
      return rows
    },
    async statusForChat(_db, who, key, taskId) {
      assert.deepEqual([who, key], [binding, session])
      reads.push(taskId)
      if (taskId === 'private-a') return { status: '模拟生图 · 生成中', progress: 37 }
      if (taskId === 'private-b') return { status: '真实生图 · 结果未知', reason: '结果尚未确认，请勿重复生成' }
    },
  }, binding, session)
  const run = (...calls: Call[]) => queries.run(null, { content: null, calls }, new AbortController().signal)
  return { reads, run, report: queries.report, access:queries.access }
}

test('空列表直接结束，只报告本会话没有记录', async () => {
  const { run, reads } = fixture([])
  const { done } = await run(list('l'))
  assert.ok(done)
  assert.match(done, /会话/u)
  assert.match(done, /暂无|没有|未找到|未查到/u)
  assert.doesNotMatch(done, /两次|2 次|失败|重试/u)
  assert.deepEqual(reads, ['list'])
})

test('注册表的声明和实际接受的调用一致，丢弃调用附言和重复键', () => {
  for (const access of ['list',[],[1],[2],[1,2]] as const) {
    const tools = chatTools(access)
    assert.equal(tools.length,access.length ? 1 : 0)
    for (const name of ['list_recent_images','get_image_status','fromChat','constructor','__proto__','toString']) {
      for (const args of ['{}','{"index":1}','{"index":2}','{"index":1,"index":2}','{"index":2,"index":2}']) {
        const item = {id:'one',type:'function',function:{name,arguments:args}}
        const parsed = toolRequest({content:'不可带入下一步',tool_calls:[item]},'fake-key',{access,messages:[]})
        const offered = tools[0]?.function.name === name && (access === 'list' ? args==='{}'
          : access.some(n=>args===JSON.stringify({index:n})))
        assert.equal(!!parsed,offered)
        if (parsed) assert.equal(parsed.content,null)
      }
    }
  }
})

test('实际执行时也拒绝批内和跨步重号、额外参数与伪造工具，同批零读取', async () => {
  const {run,reads} = fixture()
  await run(list('first'))
  for (const wrong of [detail('first',2),detail('same',2),detail('bad id',2),
    {...detail('extra',2),taskId:'private-a'}, {id:'other',name:'constructor',index:2}]) {
    await assert.rejects(run(detail('same',1),wrong as Call),/未开放/u)
  }
  assert.deepEqual(reads,['list'])
  await run(detail('same',1),detail('other',2))
  assert.deepEqual(reads,['list','private-a','private-b'])
})

test('按目标展示混合模式，详情替代列表旧状态，未知结果不补百分比或推断费用', async () => {
  const { run, report, reads } = fixture()
  await run(list('l'))
  const { messages, done, progress } = await run(detail('a', 1), detail('b', 2))
  assert.deepEqual(progress,[
    {kindCode:ChatStep.Detail,index:1,found:true},{kindCode:ChatStep.Detail,index:2,found:true},
  ])
  assert.equal(done, undefined)
  assert.deepEqual(messages.flatMap(m => m.role === 'tool' ? [m.tool_call_id] : []), ['a', 'b'])
  const first = report('latest'), second = report('previous'), both = report('both')
  assert.match(first, /模拟生图.*生成中/u)
  assert.match(first, /37%/u)
  assert.doesNotMatch(first, /真实生图|已登记/u)
  assert.match(second, /真实生图.*结果未知/u)
  assert.match(second, /请勿重复生成/u)
  assert.doesNotMatch(second, /模拟生图|生成中|%|扣费/u)
  assert.match(both, /37%/u)
  assert.match(both, /结果未知/u)
  assert.doesNotMatch(JSON.stringify({ messages, both }), /private-|taskId|employeeId/u)
  assert.deepEqual(reads, ['list', 'private-a', 'private-b'])
})

test('只授予本轮列表已有且未读的序号，越权批次整体拒绝、零额外读取', async () => {
  const { run, reads } = fixture()
  await assert.rejects(run(detail('early',1)))
  await assert.rejects(run(list('l'),detail('guess',1)))
  await assert.rejects(run(list('a'),list('b')))
  assert.deepEqual(reads, [])
  await run(list('l'))
  await assert.rejects(run(list('again')))
  await assert.rejects(run(detail('x',1),detail('y',1)))
  assert.deepEqual(reads, ['list'])
  await run(detail('older',2))
  await assert.rejects(run(detail('fresh',1),detail('cached',2)))
  await assert.rejects(run(detail('again',2)))
  assert.deepEqual(reads, ['list','private-b'])
  await run(detail('latest',1))
  assert.deepEqual(reads, ['list','private-b','private-a'])
})

test('详情消失后不能沿用列表的成功状态，重复读取也不再访问原任务', async () => {
  const { run, reads, report } = fixture([
    { taskId: 'private-missing', simulated: false, status: '真实生图 · 已生成并归档' },
  ])
  await run(list('l'))
  assert.deepEqual((await run(detail('missing', 1))).progress,[{kindCode:ChatStep.Detail,index:1,found:false}])
  const answer = report('latest')
  assert.doesNotMatch(answer, /已生成|已归档|成功|private-/u)
  assert.match(answer, /无法|没有|未查到|不可用|未找到|核对|未能/u)
  await assert.rejects(run(detail('again', 1)))
  assert.deepEqual(reads, ['list', 'private-missing'])
})

test('本轮可用工具由快照决定，读过详情的序号即时移除', async () => {
  const {run,access} = fixture()
  assert.equal(access(),'list')
  await run(list('l'))
  assert.deepEqual(access(),[1,2])
  await run(detail('d2',2))
  assert.deepEqual(access(),[1])
  await run(detail('d1',1))
  assert.deepEqual(access(),[])
  const empty = fixture([])
  await empty.run(list('none'))
  assert.deepEqual(empty.access(),[])
})

test('两条记录可请用户澄清，只有一条时不能把上一条误指向最新任务', async () => {
  const two = fixture()
  await two.run(list('l'))
  const question = two.report('clarify')
  assert.match(question, /最新/u)
  assert.match(question, /上一条|倒数第二/u)
  assert.deepEqual(two.reads, ['list'])
  const one = fixture(tasks.slice(0, 1))
  await one.run(list('l'))
  await assert.rejects(one.run(detail('absent', 2)))
  const previous = one.report('previous')
  assert.doesNotMatch(previous, /已登记|模拟生图|private-/u)
  assert.match(previous, /没有|暂无|核对|未找到/u)
  assert.deepEqual(one.reads, ['list'])
})
