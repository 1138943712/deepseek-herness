import test from 'node:test'
import assert from 'node:assert/strict'
import { qualityBoard } from '../../apps/gateway/agent-quality-board.ts'
import { agentStepCodes as steps,deliveryOutcomeCodes as outcomes,
  type AgentDay,type AgentDeliveryGroup } from '../../packages/contracts/agent-settings.ts'
import { sampleDeliveries,sampleOverview } from './agent-settings-fixture.ts'

const {reviews,delivery}=qualityBoard()
const event=(kind:number,count=1)=>({kind,count,avgMs:null,tool:null})
const day:AgentDay={...sampleOverview[0],events:[...sampleOverview[0].events,
  event(steps.quality_pass,2),event(steps.quality_repair),event(steps.quality_clarify),
  event(steps.correction,5),event(steps.wrong_tool,3),event(999)]}
test('按终审事件分母统计直接通过和修正，不用任务、纠错、重试或工具异常替代',()=>{
  assert.deepEqual(reviews([day],steps),{
    pass:2n,repair:1n,clarify:1n,reviewed:4n,passRate:'50.0%',repairRate:'25.0%',
    recovered:1n,resumed:2n,recoveryRate:'50.0%',tools:4n,
  })
})
test('跨日汇总先合计再求比率，允许前一日任务在当天终审',()=>{
  const empty=sampleOverview[1]
  const total=reviews([day,{...empty,events:[event(steps.quality_pass,2)]}],steps)
  assert.equal(total.passRate,'66.7%')
  assert.equal(total.repairRate,'16.7%')
  assert.equal(total.recoveryRate,'50.0%')
})
test('空分母显示未知，存在澄清或恢复未交付时正确显示零',()=>{
  const empty=reviews(sampleOverview.slice(1),steps)
  assert.equal(empty.recoveryRate,'—')
  assert.equal(empty.passRate,'—')
  assert.equal(empty.repairRate,'—')
  const stalled=reviews([{...day,recovered:0,events:[event(steps.quality_clarify)]}],steps)
  assert.equal(stalled.passRate,'0.0%')
  assert.equal(stalled.recoveryRate,'0.0%')
})
test('成功均价只纳入已交付轮次，保留该轮中失败调用的估价',()=>{
  const result=delivery(sampleDeliveries,outcomes)
  assert.equal(result.estimate,'¥0.15')
  assert.equal(result.actual,'¥0.1')
  assert.equal(result.top?.reasonCode,30)
  assert.equal(result.top?.runs,2)
  assert.equal(result.undelivered,3n)
})
const calculate=(edit:Partial<AgentDeliveryGroup>)=>delivery({...sampleDeliveries,groups:[{...sampleDeliveries.groups[0],...edit}]},outcomes)
test('估价与实扣覆盖独立计算，任一笔缺失不摊到整轮',()=>{
  const estimate=calculate({estimateCount:2,unestimatedRuns:1})
  assert.equal(estimate.estimate,'—')
  assert.equal(estimate.actual,'¥0.1')
  const actual=calculate({billedCount:2,unbilledRuns:1})
  assert.equal(actual.estimate,'¥0.15')
  assert.equal(actual.actual,'—')
})
test('无调用、无交付、未知状态不推断零元或失败原因',()=>{
  const free=calculate({calls:0,failedCalls:0,estimateCount:0,billedCount:0,cost:null,estimatedCost:null})
  assert.equal(free.estimate,'—')
  assert.equal(free.actual,'—')
  const unknown=calculate({outcomeCode:999})
  assert.equal(unknown.estimate,'—')
  assert.equal(unknown.top,undefined)
  assert.equal(unknown.undelivered,0n)
})
test('十位定点人民币半入，准确显示已知零值、极小金额和超大值',()=>{
  const tiny=calculate({estimatedCost:'0.0000000001',cost:'0.0000000000'})
  assert.equal(tiny.estimate,'¥0.0000000001')
  assert.equal(tiny.actual,'¥0')
  const huge=calculate({runs:3,cost:'0.0000000001',estimatedCost:'30000000000000000000000000.1234567890'})
  assert.equal(huge.estimate,'¥10000000000000000000000000.041152263')
  assert.equal(huge.actual,'<¥0.0000000001')
})
