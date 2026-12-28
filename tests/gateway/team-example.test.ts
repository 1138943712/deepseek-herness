import assert from 'node:assert/strict'
import test from 'node:test'
import { assessBrief } from '../../apps/gateway/team-auto.ts'
import { writeBrief } from '../../apps/gateway/team-brief.ts'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { checkBrief } from '../../apps/gateway/team-quality.ts'
import { structuredPlan } from '../../apps/gateway/team-structured.ts'
import { scheduleExample } from '../../apps/gateway/team-example.ts'
import type { TeamModelOptions } from '../../apps/gateway/team-model.ts'

const q='为书社制定具体排班。读者是单间教室座位数的两倍，每间教室有35个座位，两间教室须错时使用，主持人上午9点到12点，每场70分钟，换场至少20分钟。'
test('分批人数和首尾由本地复算，按每人只参加一场给出可核实的示例',()=>{
  const {example}=scheduleExample(q)
  assert.ok(example)
  assert.match(example,/70人.*每人.*一场/)
  assert.match(example,/09:00–10:10，35人.*10:30–11:40，35人/u)
  assert.match(example,/总用时160分钟.*余20分钟/u)
  const other='具体排班，91人报名，每间教室35座，错时，下午1点至5点，每场60分钟，换场15分钟。'
  assert.match(scheduleExample(other).example??'',/13:00–14:00，35人.*14:15–15:15，35人.*15:30–16:30，21人.*总用时210分钟.*余30分钟/u)
  for(const text of [q.replace('至少20','至少41'),q.replace('35个座位','若干座位'),q.replace('换场至少20分钟','换场时间待定'),
    q+'每人都要参加两场。',q+'不得分批。',q+'两个教室分别有30座和40座。',q+'分三场。',q.replace('70分钟','最多70分钟')])
    assert.deepEqual(scheduleExample(text),{},text)
})

test('预算和排班仅接受各自任务的固定说明，混合任务同时保留两类核算',async()=>{
  for(const [question,plan,budget] of [['请为诗歌分享会拟定方案，约两百字。',false,false],
    ['为诗歌分享会做方案，列三项开支和合计。',false,true],
    ['请为分享会排班，预算不超过300元。',true,true],[q,true,false]] as const) {
    const systems:string[]=[]
    const opts:TeamModelOptions={request:async(_,init)=>{
      systems.push(JSON.parse(String(init?.body)).messages[0].content)
      return Response.json({choices:[]})
    },key:'fake-scope',signal:AbortSignal.timeout(3000),maxTokens:1000,requestTimeoutMs:1500}
    await assessBrief(opts,question)
    await writeBrief(opts,28,question,{plan:'初稿',risks:'风险'})
    await checkBrief(opts,question,briefConstraints(question),'候选')
    assert.equal(systems.length,3)
    for(const system of systems) {
      assert.equal(/排班|场次|换场/u.test(system),plan)
      assert.equal(/分项金额/u.test(system),budget)
      assert.ok(!system.includes('诗歌分享会') && !system.includes('300元'))
    }
  }
})

test('各文字角色使用同一来源的参考排班，不读历史、不拼接到系统消息、不增加调用',async()=>{
  const bodies:{messages:{content:string}[];tool_choice:string}[]=[]
  const opts:TeamModelOptions={request:async(_,init)=>{
    bodies.push(JSON.parse(String(init?.body)))
    return Response.json({choices:[]})
  },key:'fake-schedule-test',signal:AbortSignal.timeout(3000),maxTokens:1000,requestTimeoutMs:1500}
  await assessBrief(opts,q)
  await writeBrief(opts,26,q)
  await writeBrief(opts,27,q)
  await writeBrief(opts,28,q,{plan:'草稿',risks:'风险'})
  await checkBrief(opts,q,briefConstraints(q),'候选稿')
  assert.equal(bodies.length,5)
  for(const {messages,tool_choice} of bodies) {
    assert.equal(messages.length,2)
    assert.equal(tool_choice,'none')
    assert.doesNotMatch(messages[0].content,/10:30|35人/u)
    const data=JSON.parse(messages[1].content)
    assert.equal(data.question,q)
    assert.ok(data.facts)
    assert.equal(data.facts,structuredPlan(q)?.block)
    assert.equal(data.example,undefined)
  }
})

test('自动分段起草只看主题、分工和科目，独立终审仍收到本轮完整原话及原金额',async()=>{
  const task='为春风书屋策划阅读节活动方案并分析风险，写出春风书屋全名。预算上限为470元，材料费120元、场地费240元、茶点费80元。列出三项开支和合计，计算剩余金额。'
  const records:Record<string,unknown>[]=[]
  const opts:TeamModelOptions={request:async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.equal(body.tool_choice,'none')
    records.push(JSON.parse(body.messages[1].content))
    return Response.json({choices:[]})
  },key:'test-local',signal:AbortSignal.timeout(3000),maxTokens:1000,requestTimeoutMs:1500}
  await assessBrief(opts,task,true)
  await checkBrief(opts,task,briefConstraints(task),'春风书屋组织分享。')
  const [author,review]=records
  assert.deepEqual(author.availableItems,['材料费','场地费','茶点费'])
  assert.match(String(author.subject),/春风书屋.*阅读节/u)
  assert.doesNotMatch(JSON.stringify(author),/470元|120元|240元|80元|合计|剩余金额/u)
  assert.equal(review.question,task)
  assert.match(String(review.facts),/合计440元.*结余30元/u)
  assert.deepEqual(review.names,['春风书屋'])
})
