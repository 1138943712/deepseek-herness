import assert from 'node:assert/strict'
import test from 'node:test'
import { agentTools } from '../../apps/gateway/agent-tools.ts'
import { needsTaskHistory, parseTask } from '../../apps/gateway/task-context.ts'
import { taskPlanner } from '../../apps/gateway/task-planner.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'

const list='甲10盒，甲15盒，乙20盒'
function plan(messages:string[],allow=true) {
  const question=messages.at(-1)
  const task=parseTask(messages)
  assert.ok(task && question)
  const policy=structuredClone(defaultAgentPolicy)
  policy.tools.find_duplicates=allow
  const photos={
    async recentForChat():Promise<never> {throw Error('不应读取图片')},
    async statusForChat():Promise<never> {throw Error('不应读取图片')},
  }
  const query=agentTools(photos,{employeeId:'101',version:1},
    {sessionKey:'fixture',eventKey:'fixture',refs:[],text:question},
    undefined,[],undefined,policy.maxSteps,policy.memoryEnabled,policy.tools.get_preference)
  return taskPlanner(task,question,policy,query,'synthetic-local-only')
}

test('去重时指出冲突和可选操作，重复项工具停用时不能取得澄清内容或使用上次选择',()=>{
  const notice=plan([list,'去重']).prepare()
  assert.ok(notice && 'resume' in notice && notice.resume)
  assert.match(notice.answer,/甲.*10盒.*15盒/u)
  assert.match(notice.answer,/保留第一条.*合并求和/u)
  for(const messages of [[list,'去重'],[list,'去重','保留第二条']]) {
    const denied=plan(messages,false).prepare()
    assert.equal(denied?.kind,'forbidden')
    assert.doesNotMatch(denied?.answer??'',/甲|乙|盒/u)
  }
})

for(const [reply,kept,total] of [
  ['保留第一条','10','30'],['保留第二条','15','35'],['第2条','15','35'],
  ['合并求和','25','45'],['合并','25','45'],
]) test('澄清后从已核验原话续接，模型初稿不能覆盖选择 '+reply,()=>{
  assert.equal(needsTaskHistory(reply),true)
  const history=[list,'去重',reply]
  const agent=plan(history)
  assert.equal(agent.prepare(),undefined)
  assert.equal(agent.deliver('合计1条').answer,'合计'+total+'盒。\n甲'+kept+'盒，乙20盒。')
  const next=parseTask([...history,'再加丙5盒'])
  assert.equal(next?.start,0)
  assert.deepEqual(next?.input.rows.map(row=>row.quantity),[kept,'20','5'])
})

test('没有有效澄清时，序号回复不能当成清单、数量或指令',()=>{
  for(const reply of ['保留第一条','保留第二条','保留第3条','合并求和']) {
    for(const prior of [[],[list],[list,'查重'],[list,'去重','清空当前任务'],[list,'去重','说个笑话']]) {
      const task=parseTask([...prior,reply])
      assert.ok(task?.clarify)
      assert.deepEqual(task.input.rows,[])
    }
  }
})

test('编号无效时保留澄清，换清单后不套用旧选择',()=>{
  const history=[list,'去重','保留第三条']
  assert.match(plan(history).prepare()?.answer??'',/保留第一条/u)
  assert.equal(plan([...history,'保留第二条']).deliver('').answer,'合计35盒。\n甲15盒，乙20盒。')
  assert.ok(parseTask([...history,'丙1件','保留第一条'])?.clarify)
})

test('按组、项目和单位识别冲突，合并保留定点精度和其余行',()=>{
  const task=parseTask(['A店：甲0.1盒，甲2箱，甲0.2盒；B店：甲3盒','去重','合并求和'])
  assert.deepEqual(task?.input.rows.map(row=>[row.group,row.quantity,row.unit]),
    [['A店','0.3','盒'],['A店','2','箱'],['B店','3','盒']])
})
