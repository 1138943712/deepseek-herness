/** 固定原话 → 执行本地只读工具 → 核验回执 → 检查成稿。每行是独立编写的风险语义样本。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultAgentPolicy as policy } from '../../packages/contracts/agent-settings.ts'
import { expenseFacts,factIssue,factTitle } from '../../apps/gateway/branch-facts.ts'
import { branchInput } from '../../apps/gateway/branch-input.ts'
import { runMeasures,verifyReceipt } from '../../apps/gateway/branch-proof.ts'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { deliverChecked } from '../../apps/gateway/branch-delivery.ts'

const key='synthetic-only'
const question='请自主规划青禾书社读书会方案，参与人数12人，每人餐费38元，场地费200元，总预算700元，先核算总费用和结余，再根据预算安排签到流程，最后列出雨天预案。'

function checked(source:string) {
  const input=branchInput(source)
  assert.ok(input,source)
  const raw=runMeasures([{id:'verify',name:'calculate'}],policy,input,key)
  const receipt=verifyReceipt(raw,policy,input,key)
  assert.ok(receipt && receipt.evidence.kind==='expense')
  return receipt.evidence
}
function cases(topic:string,valid:boolean,claims:string[],over=false) {
  for(const claim of claims) test('事实复核 · '+topic+' · '+claim,()=>{
    const text=over?question.replace('12人','18人'):question
    const evidence=checked(text)
    assert.equal(evidence.total,over?'884':'656')
    assert.equal(evidence.balance,over?'-184':'44')
    const result=deliverChecked(text,briefConstraints(text),'青禾书社读书会，'+claim+'。入口签到，雨天转室内。',evidence)
    if(valid) {
      assert.equal(result.reason,undefined,claim)
      assert.ok(result.answer.includes(claim))
      assert.match(result.answer,over?/合计 884 元，预算 700 元，超支 184 元/u:/合计 656 元，预算 700 元，结余 44 元/u)
    } else {
      assert.ok(result.reason,claim)
      assert.ok(!result.answer.includes(claim))
    }
  })
}
cases('同一总预算',true,[
  '总预算为人民币700元','总预算七百元','在柒佰圆的预算内','总经费上限为700元','预算为￥700.00',
  '本次活动预算700.00元','总经费为人民币柒佰元整','活动经费：７００元','按 700 元总预算执行','经费上限700块钱',
  '预算总额人民币700元','总预算为**700**元','总预算700元，结余44元','根据700元的预算安排','费用符合预算',
])
cases('分项与单位',true,[
  '场地费200元','每人餐费38元','每位餐费三十八元','人均餐费为38.00元','餐费每人38元',
  '场地费为人民币二百元','场租200元','场租费二百元','餐费456元','餐费合计456元',
  '餐费小计肆佰伍拾陆元','餐费38元/人','餐费单价38元','场地费200元，餐费小计456元，合计656元','餐费开支456元',
])
cases('核算结论',true,[
  '总费用为656元','预计总支出656元','总开支共计六百五十六元','合计人民币656元','合计陆佰伍拾陆圆整',
  '实际支出656元','预算余额为44元','结余四十四元','经费尚余44元','节余44块钱',
  '剩余预算44元','活动费合计656元','总费用为656元，预算为700元，结余为44元','按预算执行，未超支','开支低于预算',
])
cases('实际参与人数和独立资源',true,[
  '参与人数12人','参与者共十二人','按12人准备签到材料','为全部十二名参与者准备签到贴','实际到场人数按12人准备',
  '预计12位读者出席','报名人数十二人','参加者一共十二位','安排两人负责签到','志愿者共3人',
  '每组6人分组讨论','共计十二名会员参与','设置两个签到点，每处一人值守','会场容量18人，实到12人','如有三人迟到则延时签到',
])
cases('人数不符',false,[
  '参与人数为18人','参加人数改为18人','参与者共十八人','按18人准备签到材料','为全部18名参与者准备签到贴',
  '实际到场人数按18人准备','本次活动需要18人参加','请18位读者入场','共计十八名会员参与','到场人数十八人',
  '参加者一共十八位','实到18人','报名人数十八人','活动共18人','参与人数18名',
])
cases('单价和总价混用',false,[
  '每人预算700元','每名参与者的预算为700元','人均预算七百元','每个读者预算为700元','按每位读者预算700元',
  '总预算700元/人','人均餐费456元','餐费合计38元','餐费每位456元','每人场地费200元',
  '总预算为656元','总经费为四十四元','合计700元','每名会员的总费用656元','总预算为柒佰零壹元',
])
cases('未授权金额',false,[
  '额外收取44元','车费44元','预算700元，另收三十八元','场地费38元','餐费200元',
  '入场费人民币200元','追加预算700元','总费用为655元','餐费38元/组','场租费二百零一元',
  '配送费¥44','需支付700美元','费用为EUR656','剩余预算456元','新增支出二百元',
])
cases('预算方向错误',false,[
  '实际费用超过了预算','实际已超支','本次经费不足','原方案预算不足','当前开支超出预算',
  '总费用高于预算','当前超支44元','尚有缺口四十四元','余额为45元','结余负44元',
  '预算已用完','经费刚好用尽','本次预算有缺口','总开销超出了预算','实际花费超过总经费',
])
cases('确实超支时的结论',true,[
  '总预算700元，超支184元','总费用884元','预算缺口壹佰捌拾肆元','预算不足，需调整餐费','总费用高于预算',
  '当前开支超出预算','建议和场地方协商，尽量控制在预算内','建议调整餐费以避免超支','若预算足够则按原计划执行','本次参与人数18人',
  '参加者共十八人','实际已超支','现有分项超支','场地费200元','餐费684元',
],true)
cases('超支时不得误报结余',false,[
  '预算充足','预算仍有余','总费用没有超过预算','当前开支低于预算','原方案在预算内',
  '实际支出符合预算','无需削减，预算已经足够','当前未超支','经费有结余','结余184元',
  '结余一百八十四元','超支44元','现有开支可以控制在预算内','本次经费尚余184元','当前预算刚好用完',
],true)


test('核验错误按来源和分项定位，不将草稿、金额或调用编号写入提示',()=>{
  const proof=checked(question)
  const facts=expenseFacts(proof)
  assert.deepEqual(facts.find(f=>f.field==='people'),{field:'people',origin:'source',value:'12',unit:'人'})
  assert.deepEqual(facts.find(f=>f.item===1 && f.field==='subtotal'),
    {field:'subtotal',origin:'tool',value:'456',unit:'元',item:1})
  for(const [claim,expected] of [
    ['参与人数十三人','原话中的参与人数'],['预算六百元','原话中的总预算'],['合计三百元','核算结果中的合计'],
    ['每人餐费20元','原话中的第1项单价'],['场地费201元','核算结果中的第2项分项小计'],
    ['预算不足','核算结果中的预算结论'],['不明车费44元','核算结果中的未核实金额'],
  ]) {
    const issue=factIssue(proof,claim)
    assert.ok(issue)
    assert.equal(factTitle(issue),expected)
    assert.ok(!JSON.stringify(issue).includes(claim))
  }
})
for(const [source,total,balance] of [
  ['参与人数十二人，每人餐费三十八元，场地费两百元，总预算七百元','656','44'],
  ['十二名读者，人均餐费三十八元五角，场地费贰佰圆，总经费人民币柒佰元整','662','38'],
  ['两位读者，每人材料费三元零五分，预算￥6.10','6.1','0'],
  ['报名人数二十人，打印费每人零点八五元，场租一百零五元，总预算一百二十元','122','-2'],
  ['两名会员，交通费每位八角五分，总预算2块钱','1.7','0.3'],
  ['二十人，门票每人壹元，场租叁拾圆，预算五十元','50','0'],
  ['4位参加者，材料费每位二元五角，设备费十元整，预算20.00元','20','0'],
  ['到场人数十二人，每人餐费￥38.00，场地费200元，总经费￥700','656','44'],
]) test('定点核算 · '+source,()=>{
  const proof=checked(question.replace(/参与人数.*?总预算700元/u,source))
  assert.equal(proof.total,total)
  assert.equal(proof.balance,balance)
})
for(const input of ['总预算一百二元','总预算七百元或八百元','场租两百元，场租费200元，总预算七百元',
  '总预算700元1角2分5厘','总预算人民币七百美元','总预算700.2元8角','总预算+700元','总预算玖佰点零零一元',
  '总预算7百元','总预算700元，另算十二人','总预算700.000元','总预算七百元，另有二人']) test('拒绝歧义单位 · '+input,()=>{
  assert.equal(branchInput(question.replace('总预算700元',input)),undefined)
})
cases('失真与反向叙述',false,[
  '实际人数十八位','此次读书会共18人','读者共18人到场','参与人数约18人','总预算不是700元','总预算增加至700元',
  '每人有700元的预算','合计为656元/份','总预算7百元','预算为700.5元5角','总费用约655.99元',
  '按18人准备签到贴','餐费最多38元','场租费合计201元','预算700元，已超支，建议调整',
])
cases('超支调整上限',true,['每人餐费最多27.77元','每人餐费上限27.77元','目前超支，调整后争取在预算内'],true)
cases('超支调整错误',false,['每人餐费最多27.78元','场地费上限27.77元','每人餐费为27.77元','每人餐费上限为38元'],true)
test('零结余既不能称有余款，也不能称超支',()=>{
  const proof=checked(question.replace('700元','656元'))
  for(const valid of ['预算刚好用完','结余零元','实际未超支','费用等于预算']) assert.equal(factIssue(proof,valid),undefined)
  for(const bad of ['预算有余','已超支','费用低于预算','尚余一元']) assert.ok(factIssue(proof,bad),bad)
})

test('账目可信不能绕过禁购要求及最终篇幅复查',()=>{
  for(const [extra,reason] of [['不得购买礼品','budget'],['限二十字','length']]) {
    const text=question.replace('最后列出雨天预案','最后列出雨天预案，'+extra)
    const result=deliverChecked(text,briefConstraints(text),'雨天移至室内，购买礼品。',checked(text))
    assert.equal(result.reason,reason)
  }
})
