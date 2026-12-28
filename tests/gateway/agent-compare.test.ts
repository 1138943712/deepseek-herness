import assert from 'node:assert/strict'
import test from 'node:test'
import {cases,suiteId} from './agent-benchmark.ts'
import {scoreReceipts} from '../web/agent-score.ts'
import {compareScores,compareTags} from '../web/agent-compare.ts'

const zero='0.0000000000'
const sample=(fast=false)=>cases.map(({id,slot},i)=>({
  id,slot,suiteId,session:String(i+1).repeat(64),event:(i+160).toString(16).repeat(32),
  answer:'仅在合成测试内部可见',
  run:{stage:40,elapsedMs:100+i+(fast?0:50),events:[260,160,160,270],
    calls:[29,30].map((role,j)=>[j+1,role,20,1,0,1,0,fast?10:20,fast?'0.0000000200':'0.0000000400',zero])},
}))

test('总分上升且均时和总估价下降，仍单独提示退步题，摊销包含所有错题成本',()=>{
  const report=compareScores(scoreReceipts(sample(),'B1,S1'),scoreReceipts(sample(true),'S1,S2,B2'))
  assert.equal(report.status,'需复查')
  assert.deepEqual(report.regressions,['B1'])
  assert.deepEqual(report.improvements,['S2','B2'])
  assert.deepEqual(report.rows.map(row=>row.id),cases.map(c=>c.id))
  assert.deepEqual(report.rows.map(row=>row.change),['退步','持续正确','进步','进步','仍未通过','仍未通过','仍未通过','仍未通过'])
  assert.equal(report.before.accuracy,'0.2500000000')
  assert.equal(report.after.accuracy,'0.3750000000')
  assert.equal(report.before.meanMs,'153.5000000000')
  assert.equal(report.after.medianMs,'103.5000000000')
  assert.equal(report.after.calls,16)
  assert.equal(report.after.estimatedCny,'0.0000003200')
  assert.equal(report.after.estimatedPerCorrectCny,'0.0000001067')
  assert.equal(report.after.billedCny,zero)
  assert.equal(report.after.billingCoverage,'1.0000000000')
  assert.doesNotMatch(JSON.stringify(report),/slot|[0-9a-f]{64}|合成测试|书局|书社/u)
})

test('任一批存在未确认调用都需复查，部分对账不报总实扣，缺估价不摊销',()=>{
  const baseline=scoreReceipts(sample(),'S1')
  const missing=sample(true).map((r,i)=>i?r:{...r,run:{...r.run,
    calls:[[1,29,30,null,null,null,null,null,null,null],r.run.calls[1]]}})
  const current=scoreReceipts(missing,'S1')
  for(const report of [compareScores(baseline,current),compareScores(current,baseline)]) {
    assert.equal(report.status,'需复查')
    assert.deepEqual(report.regressions,[])
    assert.match(report.reviewReasons.join(''),/未确认/u)
  }
  const {after}=compareScores(baseline,current)
  assert.equal(after.failedCalls,1)
  assert.equal(after.billedCalls,15)
  assert.equal(after.billingCoverage,'0.9375000000')
  assert.equal(after.billedCny,null)
  assert.equal(after.estimatedCny,null)
  assert.equal(after.estimatedPerCorrectCny,null)
})

test('无调用、无正确题和未对账分别处理，拒绝同一批次和错误参数',()=>{
  const empty=scoreReceipts(sample().map(r=>({...r,run:{...r.run,events:[130],calls:[]}})),'none')
  const pending=scoreReceipts(sample().map(r=>({...r,run:{...r.run,calls:r.run.calls.map(c=>[...c.slice(0,9),null])}})),'B2')
  const report=compareScores(empty,pending)
  assert.notEqual(report.status,'需复查')
  assert.equal(report.before.billingCoverage,null)
  assert.equal(report.before.estimatedCny,zero)
  assert.equal(report.before.estimatedPerCorrectCny,null)
  assert.equal(report.after.billingCoverage,zero)
  assert.equal(report.after.billedCny,null)
  assert.throws(()=>compareTags(['v47','none','v47','B1']))
  assert.throws(()=>compareTags(['v47','none','v48']))
})
