import assert from 'node:assert/strict'
import test from 'node:test'
import { agentTools } from '../../apps/gateway/agent-tools.ts'
import { parseTask } from '../../apps/gateway/task-context.ts'
import { taskPlanner } from '../../apps/gateway/task-planner.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'

function plan(messages:string[],policy=structuredClone(defaultAgentPolicy)) {
  const text=messages.at(-1)
  const task=parseTask(messages)
  assert.ok(text && task)
  const query=agentTools({
    async recentForChat():Promise<never> {throw Error('禁止查图')},
    async statusForChat():Promise<never> {throw Error('禁止查图')},
  },{employeeId:'101',version:1},{text,sessionKey:'test-session',eventKey:'test-event',refs:[]},
  undefined,[],undefined,policy.maxSteps,policy.memoryEnabled,policy.tools.get_preference)
  return taskPlanner(task,text,policy,query,'synthetic-only')
}
const order='甲13盒，乙7盒，甲13盒，丙23盒'
test('可直接复算的清单明确走本地，并保留筛选、单位和汇总要求',()=>{
  const cases:[string[],string][]=[
    [[order+'，合计'],'合计56盒。\n甲13盒，乙7盒，甲13盒，丙23盒。'],
    [[order+'，按数量降序，查重并生成表格','再加丁16盒，只给汇总'],'72盒'],
    [[order,'乙改成8盒，只给合计'],'57盒'],
    [[order,'按数量升序'],'合计56盒。\n乙7盒，甲13盒，甲13盒，丙23盒。'],
    [[order+'，筛选数量大于10盒','再加丁6盒，只给汇总'],'49盒'],
    [['甲1.2斤，乙3.4斤，丙5盒，只给汇总'],'4.6斤，5盒'],
  ]
  for(const [input,answer] of cases) {
    const planner=plan(input)
    assert.equal(planner.prepare(),undefined)
    assert.equal(planner.local(),true,input.join(' → '))
    assert.equal(planner.deliver('').answer,answer)
  }
})
test('协作、需偏好、未明示的任务、歧义、表格和旧的模型断点不被本地分支截获',()=>{
  for(const input of [
    [order],[order,'多智能体协作：只给汇总'],['协作处理：'+order+'，合计'],
    [order,'再加丁16盒，按我的习惯整理'],[order,'按偏好合计'],
    [order,'再加丁16盒，生成表格'],[order,'甲改成5盒'],[order,'按数量降序并查重'],
    [order,'合并求和'],[order,'比较第一组甲3盒，第二组甲4盒'],['计算 17+3'],
  ]) assert.equal(plan(input).local(),false,input.join(' → '))
  const policy=structuredClone(defaultAgentPolicy)
  policy.tools.aggregate_data=false
  const denied=plan([order,'再加丁16盒，只给汇总'],policy)
  assert.equal(denied.local(),false)
  assert.equal(denied.prepare()?.kind,'forbidden')
  const resumed=plan([order,'再加丁16盒，只给汇总'])
  assert.ok(resumed.adjust('invalid_output'))
  assert.equal(resumed.local(),false)
})
