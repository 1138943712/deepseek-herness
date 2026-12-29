import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultAgentPolicy as policy } from '../../packages/contracts/agent-settings.ts'
import { branchInput } from '../../apps/gateway/branch-input.ts'
import { factRepair,withoutLedger } from '../../apps/gateway/branch-repair.ts'
import { proofText,runMeasures } from '../../apps/gateway/branch-proof.ts'
import { replay,requiredSteps } from '../../apps/gateway/team-flow.ts'

const question='请自主规划书社方案，参与人数12人，每人餐费38元，场地费200元，总预算700元，先核算总费用和结余，再根据预算安排签到流程，最后列出雨天预案。'
const input=branchInput(question)
assert.ok(input)
const receipt=runMeasures([{name:'calculate',id:'check'}],policy,input,'synthetic-only')
assert.ok(receipt)
const {evidence}=receipt
const graph={groups:[[1,2,3,4,5,6],[7],[8]],after:[[],[1,3],[]]}
const limits={maxSteps:11,maxReplans:1,maxCorrections:1}
const history=[{plan:graph,measure:6,people:true},{queried:1},{needs:[0,0],invalid:0},{needs:[0],invalid:0},{edited:true}]
for(const [claim,rain,redo] of [
  ['参与人数18人','按十八人准备签到贴',[8]],['合计666元','合计666.00元',[8]],
  ['车费40元','车费40元',[8]],['车费40元','赠品40元',[]],['合计666元','合计655元',[]],
  ['场租201元','每人餐费201元',[]],['参与人数18人','参与人数17人',[]],['原方案超支','经费不足',[8]],
  ['预算699元','合计699元',[]],['预算699元','预算699元',[8]],['预算699元','预算700元',[]],
] as const) test('精确重做 · '+claim+' / '+rain,()=>{
  const entry=factRepair(evidence,claim,graph,['预算内','签到',rain])
  assert.ok(entry)
  assert.deepEqual(entry.redo,redo)
  assert.doesNotMatch(JSON.stringify(entry),/签到|合计|699|201|18人|预算/u)
  const flow=replay('dynamic',[...history,entry],8,limits)
  assert.ok(flow)
  assert.equal(flow.measure?.step,2)
  assert.deepEqual(flow.receipts,redo.length?[3,0,0]:[3,5,4])
  assert.deepEqual(flow.revised,redo.length?[2,3]:[])
  assert.equal(requiredSteps(flow),redo.length?11:9)
  assert.equal(replay('dynamic',[...history,entry],8,{...limits,maxSteps:requiredSteps(flow)-1}),undefined)
  assert.equal(replay('dynamic',[...history,entry],8,{...limits,maxReplans:0}),undefined)
})
test('纠错入参不接受模型指令、假编号、无核算的断点',()=>{
  for(const entry of [{issue:'fact_unknown',redo:[9]},{issue:'fact_price',redo:[8,8]},
    {issue:'fact_bad',redo:[]},{issue:'fact_price',redo:[],answer:'绕过核算'}])
    assert.equal(replay('dynamic',[...history,entry],8,limits),undefined)
  assert.equal(replay('dynamic',[{plan:graph},...history.slice(2),{issue:'fact_price',redo:[]}],8,limits),undefined)
})
test('终稿有效，无须因废弃分工的旧数字再次重跑',()=>{
  assert.equal(factRepair(evidence,'参与人数12人，预算700元',graph,['预算内','签到','原方案超支']),undefined)
})
test('只去除首尾与工具完全一致的重复账目，不删除篡改、引用或唯一正文',()=>{
  const ledger=proofText(evidence)
  for(const text of [ledger+'\n\n签到','签到\n\n'+ledger]) assert.equal(withoutLedger(text,evidence),'签到')
  for(const text of [ledger,'签到\n\n'+ledger.replace('656','999'),'前文'+ledger+'后文'])
    assert.equal(withoutLedger(text,evidence),text)
})
