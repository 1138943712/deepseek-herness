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

for(const [tail,expected] of [
  ['预算1000元，人数20人',undefined],['人数20人，预算1000元',undefined],
  ['人数20人',480],['20个人',480],['二十个同事',480],['参与人数二十',480],['20名员工参加',480],
  ['预算1000元',470],['总共1000人民币',470],['预算1000人民币',470],['总预算 ￥１，０００',470],
  ['预算控制在五千以内',470],['1000 RMB',470],['30人，预算￥1000',undefined],
  ['半天，安排两项活动',490],
] as const) test('只补没有提供的字段 '+tail,()=>{
  const input=original+'，'+tail
  assert.equal(missingInputs(input),expected)
  if(expected) {
    const answer=expected===470?{people:30}:expected===480?{amount:'1000'}:{people:30,amount:'1000'}
    assert.ok(validInputs(answer,expected))
    assert.equal(missingInputs(withInputs(input,answer)),undefined)
  }
})
for(const tail of [
  '每组5人','5人一组','4人一桌','场地可容纳20人','20人的会议室','需要2名主持人','1人负责签到',
  '分别为20人和30人设计','20人或30人','二十至三十人','20或30人','15和30人分别安排','组内人数5人',
  '预算100元/人','1000元或2000元','100欧元','600港元','只要框架','先给个思路','给个范例',
  '别追问','不要再向我提问','不想提供','我不方便补充信息','你自己决定','不愿说明',
]) test('口径不明或拒绝补充时不强制暂停 '+tail,()=>assert.equal(missingInputs(original+'，'+tail),undefined))
for(const input of [
  '请教我怎么写团建方案','公司团建策划有哪些注意事项','请给团建方案起一个标题',
  '请帮我检查一下团建方案','《帮我做一个团建方案》','‘帮我做公司团建方案’','同事说“请帮我做团建方案”',
  '原句是帮我写一份公司团建方案','有人说要我写一份团建方案','帮我优化团建策划方案',
  '帮我做一个团建方案模板','请给我一份通用公司年会策划方案','请为公司团建方案生成图片','帮我拟公司年会策划范文',
]) test('非本次活动策划委托保持原通道 '+input,()=>assert.equal(missingInputs(input),undefined))

test('保留礼貌委托和没有分项金额的活动要求',()=>{
  assert.equal(missingInputs('能帮我做个公司团建方案吗？'),490)
  assert.equal(missingInputs('请帮我做一份公司年会方案，需要安全检查清单'),490)
  assert.equal(missingInputs('给我制定一份团队建设活动方案，２０个人'),480)
  assert.equal(missingInputs(original+'，20名员工，包含餐费'),480)
})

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
