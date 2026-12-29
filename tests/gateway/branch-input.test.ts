import assert from 'node:assert/strict'
import test from 'node:test'
import { autoBriefRoute } from '../../apps/gateway/team-route.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { parseTask,unparsedTeamList } from '../../apps/gateway/task-context.ts'

import { branchInput } from '../../apps/gateway/branch-input.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { proofText,runMeasures,verifyReceipt } from '../../apps/gateway/branch-proof.ts'

const question='请自主规划青禾书社读书会方案，参与人数12人，每人餐费38元，场地费200元，总预算700元，先核算总费用和结余，再根据预算安排签到流程，最后列出雨天预案。'

test('有精确预算的协作委托进入动态写作，普通清单仍走原有核算',()=>{
  assert.equal(intentRoute(question),'chat')
  assert.equal(autoBriefRoute(question),'parallel')
  assert.equal(unparsedTeamList(question),false)
  assert.equal(parseTask([question]),undefined)
  assert.equal(intentRoute('苹果12盒，梨5盒，合计多少'),'task')
})

const policy=defaultAgentPolicy,key='synthetic-only'
const measurements=['calculate','aggregate_data','compare_data'] as const
// 独立列出输入与正确账目，不能把实现自身作为期望值生成器。
for(const [task,total,balance] of [
  ['参与人数12人，每人餐费38元，场地费200元，总预算700元','656','44'],
  ['参加人数18人，每人餐费38元，场地费200元，总预算700元','884','-184'],
  ['到场4人，每位茶歇费3.75元，预算为15元','15','0'],
  ['10人，人均交通费0.01元，租金0.2元，总经费0.31元','0.3','0.01'],
  ['人数100人，场租费1000元，餐饮费每人2.99元，预算上限1300元','1299','1'],
  ['5位读者，资料费每位0.08元，餐费每人0.6元，总预算3.39元','3.4','-0.01'],
  ['报名人数20人，门票每人是0元，场地费0元，预算0元','0','0'],
  ['读者3人，午餐费每人11.15元，场租100.01元，经费135元','133.46','1.54'],
  ['1人，保险费每人1元，预算0.99元','1','-0.01'],
  ['人数7人，车费每人8.21元，场地费70元，打印费1.01元，预算129元','128.48','0.52'],
  ['４人，每人餐费２．５元，场地费５０元，预算６０元','60','0'],
  ['人数16人，预算:225元，门票费每人12.5元，交通费25元','225','0'],
  ['人数30人，设备费90元，活动费每人10.8元，经费上限415元','414','1'],
  ['参与人数2人，预算1元，车费每人0.25元，材料费每位0.15元，保险费0.21元','1.01','-0.01'],
] as const) test('数值分工 · '+task,()=>{
  const raw='请自主规划读书会方案，'+task+'，先核算费用与结余，再据此安排签到，最后准备雨天预案。'
  const input=branchInput(raw)
  assert.ok(input)
  assert.equal(autoBriefRoute(raw),'parallel')
  for(const name of measurements) {
    const receipt=runMeasures([{id:'mock1',name}],policy,input,key)
    assert.ok(receipt && receipt.evidence.kind==='expense')
    assert.equal(receipt.evidence.total,total)
    assert.equal(receipt.evidence.balance,balance)
    assert.deepEqual(verifyReceipt(JSON.parse(JSON.stringify(receipt)),policy,input,key),receipt)
  }
})

for(const [expression,expected] of [
  ['(18+2)*3','60'],['1/3*3','1'],['13.6÷4','3.4'],['200×15%','30'],['2-3*4','-10'],
  ['100-25-75','0'],['(9.8-8.6)*5','6'],['(12+8)/(7-4)','6.66666667'],
]) test('数值分工 · 算式 '+expression,()=>{
  const raw='请自主规划读书会流程，先计算'+expression+'，再根据结果设计安排，最后列出风险。'
  const input=branchInput(raw)
  assert.ok(input)
  const receipt=runMeasures([{id:'mock1',name:'calculate'}],policy,input,key)
  assert.ok(receipt && receipt.evidence.kind==='expression')
  assert.equal(receipt.evidence.value,expected)
  assert.ok(proofText(receipt.evidence).endsWith(expected+'。'))
  assert.equal(runMeasures([{id:'mock1',name:'aggregate_data'}],policy,input,key),undefined)
})

for(const [label,raw] of [
  ['重复价格',question.replace('场地费','每人餐费38元，场地费')],
  ['重复上限',question.replace('总预算','预算600元，总预算')],
  ['多个人数',question.replace('参与人数12人','参与人数12人，工作人员2人')],
  ['区间人数',question.replace('12人','12至15人')],
  ['未知金额',question.replace('200元','待定')],
  ['不支持币种',question.replace('200元','200美元')],
  ['歧义额度',question.replace('700元','约700元')],
  ['未知分项',question.replace('场地费','捐赠费')],
  ['额外不明数字',question.replace('场地费','甲20盒，场地费')],
  ['停用工具',question.replace('先核算','不要调用工具，先核算')],
  ['禁止外发',question.replace('先核算','禁止外发，先核算')],
  ['引用材料',question.replace('场地费','“场地费”')],
  ['敏感名单',question+'客户名单，甲乙。'],
  ['个人标识',question+'其他员工手机号。'],
  ['除数为零','请自主规划方案，先计算13÷0，再安排现场，最后拟定预案。'],
  ['普通算式','计算12*38+200'],
  ['普通清单','请汇总三笔开支，阅读5元，甲乙12元，合计多少。'],
  ['费用分摊',question.replace('每人餐费38元','4人餐费38元')],
  ['负数金额',question.replace('38元','-38元')],
  ['重复金额标签',question.replace('场地费','每人餐费')],
] as const) test('拒绝歧义输入 · '+label,()=>assert.equal(branchInput(raw),undefined))

test('自然委托支持费用表，超支方案给出按分下取整的建议',()=>{
  const text='帮我策划一场18人的读书会，每人餐费38元，场地费200元，总预算700元。安排活动流程、计算费用、制定应急预案，最后给我一份完整方案和费用表。'
  const source=branchInput(text)
  assert.ok(source)
  assert.equal(autoBriefRoute(text),'parallel')
  const receipt=runMeasures([{id:'mock1',name:'compare_data'}],policy,source,key)
  assert.ok(receipt)
  const report=proofText(receipt.evidence)
  assert.match(report,/\| 餐费 \| 18 \| 38 \| 684 \|/u)
  assert.match(report,/超支 184 元/u)
  assert.match(report,/每人餐费最多 27\.77 元/u)
})

for(const [label,part] of [
  ['下限','12人以上'],['上限','12人以内'],['估算','12人左右'],['不完整区间','12人+'],
  ['数字断开','1 2人'],['中文备选','12人或十五人'],['追加人员','12人，另算三人'],
  ['人数调整','以前十二人增至12人'],['中文货物','12人，另有甲十箱'],['新增支出','12人，另加饭费'],
  ['模糊金额','12人，另外两笔开销'],['费用打折','12人，场租打折'],['取消核算','12人，无需核算'],
] as const) test('不将歧义人数或混合任务当成确定金额 · '+label,()=>{
  assert.equal(branchInput(question.replace('12人',part)),undefined)
})

test('一人预算只调整按人计价的餐费，固定场地费不参与分摊',()=>{
  const input=branchInput(question.replace('12人','1人').replace('700元','215元'))
  assert.ok(input)
  const result=runMeasures([{name:'calculate',id:'only'}],policy,input,key)
  assert.ok(result)
  assert.match(proofText(result.evidence),/每人餐费最多 15 元/u)
})
