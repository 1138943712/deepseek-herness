import assert from 'node:assert/strict'
import test from 'node:test'
import { imageQueries, type ToolRequest } from '../../apps/gateway/chat-tools.ts'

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
  return { reads, run, report: queries.report }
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

test('按目标展示混合模式，详情替代列表旧状态，未知结果不补百分比或推断费用', async () => {
  const { run, report, reads } = fixture()
  await run(list('l'))
  const { messages, done } = await run(detail('a', 1), detail('b', 2))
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

test('同批与跨步重复查询复用详情，整批重复时直接结束', async () => {
  const { run, reads } = fixture()
  await run(list('l'))
  const first = await run(detail('a', 1), detail('b', 1))
  assert.deepEqual(reads, ['list', 'private-a'])
  assert.equal(first.done, undefined)
  const replies = first.messages.filter(m => m.role === 'tool')
  assert.deepEqual(replies.map(m => m.tool_call_id), ['a', 'b'])
  assert.equal(replies[0].content, replies[1].content)
  const last = await run(list('l2'), detail('c', 1))
  assert.ok(last.done)
  assert.match(last.done, /37%/u)
  assert.deepEqual(reads, ['list', 'private-a'])
})

test('先问详情可纠正，随后同批查列表和详情仍按正确序号读取', async () => {
  const { run, reads, report } = fixture()
  const first = await run(detail('early', 1))
  assert.equal(first.done, undefined)
  assert.match(JSON.stringify(first.messages), /list_recent_images/u)
  assert.deepEqual(reads, [])
  const next = await run(list('l'), detail('valid', 1))
  assert.equal(next.done, undefined)
  assert.match(report('latest'), /37%/u)
  assert.deepEqual(reads, ['list', 'private-a'])
})

test('详情消失后不能沿用列表的成功状态，重复读取也不再访问原任务', async () => {
  const { run, reads, report } = fixture([
    { taskId: 'private-missing', simulated: false, status: '真实生图 · 已生成并归档' },
  ])
  await run(list('l'))
  await run(detail('missing', 1))
  const answer = report('latest')
  assert.doesNotMatch(answer, /已生成|已归档|成功|private-/u)
  assert.match(answer, /无法|没有|未查到|不可用|未找到|核对|未能/u)
  assert.ok((await run(detail('again', 1))).done)
  assert.deepEqual(reads, ['list', 'private-missing'])
})

test('混合批次只读取新增的序号，列表始终只读一次', async () => {
  const { run, reads } = fixture()
  await run(list('l'), detail('a', 1))
  const { done, messages } = await run(detail('cached', 1), detail('new', 2))
  assert.equal(done, undefined)
  assert.deepEqual(reads, ['list', 'private-a', 'private-b'])
  const replies = messages.filter(m => m.role === 'tool')
  assert.deepEqual(replies.map(m => m.tool_call_id), ['cached', 'new'])
  assert.match(replies[0].content, /37/u)
  assert.match(replies[1].content, /结果未知/u)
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
  await one.run(detail('absent', 2))
  const previous = one.report('previous')
  assert.doesNotMatch(previous, /已登记|模拟生图|private-/u)
  assert.match(previous, /没有|暂无|核对|未找到/u)
  assert.deepEqual(one.reads, ['list'])
})
