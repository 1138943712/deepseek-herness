import assert from 'node:assert/strict'
import test from 'node:test'
import { ChatStep } from '../../packages/contracts/chat-progress.ts'
import { chatTools, imageQueries, toolRequest, type ToolRequest } from '../../apps/gateway/chat-tools.ts'

type Call = ToolRequest['calls'][number]
const list = (id: string): Call => ({ id, name: 'list_recent_images' })
const detail = (id: string, index: 1 | 2): Call => ({ id, name: 'get_image_status', index })
const tasks = [
  { taskId: 'private-a', simulated: true, failed: false, status: '模拟生图 · 已登记，等待提交' },
  { taskId: 'private-b', simulated: false, failed: false, status: '真实生图 · 生成中' },
]
const binding = { employeeId: '101', version: 7 }
const session = 'private-session'

function fixture(rows = tasks, question = '', focusKey?:string) {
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
  }, binding, session, question, focusKey)
  const run = (...calls: Call[]) => queries.run(null, { content: null, calls }, new AbortController().signal)
  return { reads, run, report: queries.report, access:queries.access, focus:queries.focus }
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

test('追问刷新列表并重定位当前或另一条，原对象移出最近两条时不猜测',async()=>{
  const q=fixture(tasks,'查最新一张进度')
  await q.run(list('first'))
  const listed=q.focus()
  assert.ok(listed)
  await q.run(detail('d',1))
  const anchor=q.focus()
  assert.ok(anchor?.other)
  assert.deepEqual(listed,anchor)
  assert.doesNotMatch(JSON.stringify(anchor),/private|状态|模拟|进度/u)
  const fresh={...tasks[1],taskId:'new'}
  const shifted=fixture([fresh,tasks[0]],'它现在好了吗？',anchor.current)
  await shifted.run(list('refresh'))
  assert.deepEqual(shifted.access(),[2])
  assert.match((await shifted.run(detail('update',2))).done ?? '',/^上一条.*37%/u)
  assert.deepEqual(shifted.reads,['list','private-a'])
  const other=fixture(tasks,'那另一张呢？',anchor.other)
  await other.run(list('refresh'))
  assert.deepEqual(other.access(),[2])
  assert.match((await other.run(detail('other',2))).done ?? '',/结果未知/u)
  for (const rows of [[fresh,tasks[0]],[]]) {
    const lost=fixture(rows,'那另一张呢？',anchor.other)
    assert.match((await lost.run(list('refresh'))).done ?? '',/不在/u)
    assert.deepEqual(lost.access(),[])
    assert.deepEqual(lost.reads,['list'])
    assert.equal(lost.focus(),undefined)
  }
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
  const { run, reads, report, focus } = fixture([
    { taskId: 'private-missing', simulated: false, failed:false, status: '真实生图 · 已生成并归档' },
  ])
  await run(list('l'))
  assert.deepEqual((await run(detail('missing', 1))).progress,[{kindCode:ChatStep.Detail,index:1,found:false}])
  assert.equal(focus(),undefined)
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

test('限定较早一张，防止模型查错或提前结束时切换目标', async () => {
  for (const question of ['最近两张里较早的那张是什么进度？','查倒数第二张的具体进度','只查上一张的详情']) {
    const {run,reads,report,access} = fixture(tasks,question)
    assert.equal((await run(list('l'))).done,undefined)
    assert.deepEqual(access(),[2])
    assert.match(report('latest'),/^上一条/u)
    await assert.rejects(run(detail('wrong',1)))
    assert.deepEqual(reads,['list'])
    const done = (await run(detail('ok',2))).done
    assert.match(done ?? '',/^上一条.*真实生图.*结果未知/u)
    assert.doesNotMatch(done ?? '',/最新一条|模拟生图/u)
  }
  const one = fixture([tasks[0]],'上一张的详情')
  assert.match((await one.run(list('l'))).done ?? '',/没有对应/u)
  assert.deepEqual(one.access(),[])
  for (const question of ['倒数第三张的状态','上一个会话最新图片的详情','别的聊天里那张图的进度',
    '不要查我的生图记录，只解释怎么用','这次不用调用工具，说明查图方法']) {
    const q = fixture(tasks,question)
    assert.deepEqual(q.access(),[],question)
    await assert.rejects(q.run(list('l')),/未开放/u)
    assert.match(q.report(),/只能查询当前会话最近两条|跳过图片记录查询/u)
    assert.deepEqual(q.reads,[])
  }
})

test('仅概览及按失败条件查详情，未知状态不推断为失败', async () => {
  const rows = [{...tasks[0],status:'真实生图 · 结果未知'},tasks[1]]
  for (const question of ['最近两张只列状态','两张图有失败的再查原因，否则只列状态']) {
    const {run,reads,access} = fixture(rows,question)
    const first = await run(list('l'))
    assert.match(first.done ?? '',/结果未知.*\n上一条.*生成中/u)
    assert.deepEqual(access(),[])
    await assert.rejects(run(detail('guess',1)))
    assert.deepEqual(reads,['list'])
  }
  const {run,access,report} = fixture([rows[0],{...rows[1],failed:true,status:'真实生图 · 失败'}],
    '两张图有失败的再查原因，否则只列状态')
  await run(list('l'))
  assert.deepEqual(access(),[2])
  assert.match(report('previous'),/结果未知.*\n上一条.*详情尚未核实/u)
  // 详情变为未知后，以新状态覆盖原列表，保留另一条概览。
  const {done} = await run(detail('check',2))
  assert.match(done ?? '',/结果未知.*\n上一条.*结果未知/u)
  assert.doesNotMatch(done ?? '',/失败/u)
})

test('两张都查具体进度时允许分步或同批执行，齐备后直接完成', async () => {
  for (const parallel of [true,false]) {
    const {run,access} = fixture(tasks,'最近两张图都查具体进度，有失败的告诉我原因')
    await run(list('records'))
    assert.deepEqual(access(),[1,2])
    if (!parallel) {
      assert.equal((await run(detail('second',2))).done,undefined)
      assert.deepEqual(access(),[1])
    }
    const result = parallel ? await run(detail('second',2),detail('first',1)) : await run(detail('first',1))
    assert.match(result.done ?? '',/^最新一条.*37%.*\n上一条.*未知/u)
    assert.deepEqual(access(),[])
  }
})

test('数量、序数、排除和条件叠加时不得扩大查询目标或回传被排除的状态',async()=>{
  for (const question of ['只查倒数第二张，如果失败再查原因','最近两张里只查上一张，如果失败再查原因',
    '查第2张，若失败核实原因','不查最新一张，只看上一张，有失败的再查原因']) {
    const {run,access,reads} = fixture([{...tasks[0],failed:true},tasks[1]],question)
    const result = await run(list('check'))
    assert.match(result.done ?? '',/^上一条/u)
    assert.doesNotMatch(JSON.stringify(result.messages),/已登记/u)
    assert.deepEqual(access(),[])
    assert.deepEqual(reads,['list'])
  }
  for (const question of ['只查最新一张，不查上一张','跳过倒数第二张，只核实最新一张','不要查上一张，查最新一张']) {
    const {run,access} = fixture(tasks,question)
    const first = await run(list('check'))
    assert.doesNotMatch(JSON.stringify(first.messages),/生成中/u)
    assert.deepEqual(access(),[1])
    await assert.rejects(run(detail('wrong',2)))
  }
  for (const question of ['最新两张图都查具体进度','最新的2张分别查详情']) {
    const q = fixture(tasks,question)
    await q.run(list('check'))
    assert.deepEqual(q.access(),[1,2])
  }
  for (const question of ['只查上张图的失败原因是什么','只看上一张的失败原因']) {
    const q = fixture(tasks,question)
    await q.run(list('check'))
    assert.deepEqual(q.access(),[2])
  }
})
