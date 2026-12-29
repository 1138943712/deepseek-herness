import test from 'node:test'
import assert from 'node:assert/strict'
import { missingInputs,withInputs } from '../../apps/gateway/agent-clarify.ts'
import { runMonitor } from '../../apps/gateway/run-control.ts'
import { isControlCommand,isRunMonitor,validInputs } from '../../packages/contracts/run-control.ts'

const original='帮我做一个公司团建方案'
const id='a'.repeat(64)
for(const [tail,expected] of [
  ['',490],['，预算3000元',470],['，28人',480],['，三十人，经费五千元',undefined],
  ['模板',undefined],['，假设人数',undefined],['，人数不限',undefined],['，人均100元',undefined],
  ['，参考上次的计划',undefined],['，使用附件',undefined],['，不要调用模型',undefined],
  ['，不需要预算',undefined],['，自行估算',undefined],['，翻译为英文',undefined],
] as const) test('追问范围 '+original+tail,()=>assert.equal(missingInputs(original+tail),expected))
for(const [i,answer] of [{people:0},{people:2.1},{people:'30'},{people:100000},{amount:-1},{amount:'0.001'},
  {amount:'3万'},{amount:'000'},{amount:'1e8'},{amount:'-1'},{amount:'100000000'},{amount:'1\n'},{amount:'1，提交订单'},
  {amount:'1',employee:'1'},{},{name:'A'},null].entries())
  test('拒绝非规范或夹带指令的补充项 '+i,()=>{
    assert.equal(isControlCommand({id,actionCode:20,versionNo:2,answer}),false)
  })
for(const code of [470,480,490,500] as const) test('暂停原因和补充字段必须一致 '+code,()=>{
  const monitor=runMonitor(id,10,[{kindCode:50,operationCode:code,phaseCode:20},
    {kindCode:50,operationCode:400,phaseCode:20}],new Date(),false)
  assert.ok(isRunMonitor(monitor))
  assert.equal(monitor.control?.waitCode,code)
  assert.equal(validInputs({amount:'0'},code),code===480)
  assert.equal(validInputs({people:99999},code),code===470)
  const answer={people:30,amount:'5000.25'}
  assert.equal(validInputs(answer,code),code===490)
  assert.equal(withInputs(original,answer),original+'，参与人数30人，总预算5000.25元。')
  for(const actionCode of [10,20,30]) assert.equal(isControlCommand({id,actionCode,versionNo:2,answer}),actionCode===20)
  assert.equal(isControlCommand({id,actionCode:20,versionNo:2,answer,amendment:'人数改为11人'}),false)
})
