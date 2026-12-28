import assert from 'node:assert/strict'
import test from 'node:test'
import {cases,suiteId} from './agent-benchmark.ts'
import {scoreReceipts,scoreTag} from '../web/agent-score.ts'

const money='0.0000000000'
const fixture=()=>cases.map(({id,slot},i)=>({
  id,slot,suiteId,session:String(i+1).repeat(64),event:(i+160).toString(16).repeat(32),
  answer:'仅限合成回执的占位答复',
  run:{stage:40,elapsedMs:(i+1)*100,events:[260,160,160,i%2?280:270],
    calls:[[1,29,20,10,5,2,8,10,'0.0000280400',money],[2,30,20,10,5,2,8,20,'0.0000560800',money]]},
}))

test('按固定顺序和人工结果汇总，十位定点复核峰谷估价，不输出正文和摘要',()=>{
  const receipts=fixture()
  const report=scoreReceipts(receipts,'S1,B1')
  assert.deepEqual(report.rows[0],{id:'B1',slot:'a',passed:true,elapsedMs:100,calls:2,input:20,output:10,estimatedCny:'0.0000841200'})
  assert.deepEqual(report.summary,{correct:2,total:8,accuracy:0.25,calls:16,input:160,output:80,
    meanMs:450,medianMs:450,priced:8,estimatedCny:'0.0006729600'})
  assert.equal(report.billedCny,money)
  assert.equal(report.unbilledCalls,0)
  assert.equal(report.failedCalls,0)
  assert.equal(scoreReceipts(receipts,'none').summary.correct,0)
  assert.doesNotMatch(JSON.stringify(report),/合成回执|[0-9a-f]{64}/u)
})

test('题库、题序、员工和独立会话校验失败时拒绝评分，标签和通过项不接受路径或重复',()=>{
  const data=fixture()
  for(const arg of ['','b1','B1,','S1,S1','S5','none,B1','B1 B2']) assert.throws(()=>scoreReceipts(data,arg))
  for(const args of [[],['../x','none'],['v46','none','more']]) assert.throws(()=>scoreTag(args))
  assert.throws(()=>scoreReceipts(data.slice(1),'none'))
  for(const change of [{slot:'b'},{id:'B2'},{suiteId:'v46'},{employee:'不可见'},{answer:' '},{session:'x'},
    {session:data[1].session},{event:data[1].event},{session:data[0].event},{event:data[1].session},{run:null}])
    assert.throws(()=>scoreReceipts([{...data[0],...change},...data.slice(1)],'none'))
})

test('缺价和未对账单独报告，费用未知不影响回答判断。调用失败和澄清均不得因人工勾选而通过',()=>{
  const data=fixture()
  const receipts=data.map(({run,...entry},i)=>{
    const change=[
      {events:[260,160,160,290]},
      {stage:60},
      {calls:[[1,29,20,10,5,2,8,null,null,null],run.calls[1]]},
      {calls:[[1,29,30,null,null,null,null,null,null,null],run.calls[1]]},
      {events:[130],calls:[]},
      {events:[260,160,290,160,280]},
      {events:[260,160,160]},
      {events:[260,160,160,270,280]},
    ][i]
    return {...entry,run:{...run,...change}}
  })
  const report=scoreReceipts(receipts,cases.map(c=>c.id).join(','))
  assert.deepEqual(report.rows.filter(row=>row.passed).map(row=>row.id),['S2'])
  assert.equal(report.rows[4].estimatedCny,money)
  assert.equal(report.rows[4].input,0)
  assert.equal(report.summary.estimatedCny,null)
  assert.equal(report.summary.input,null)
  assert.equal(report.summary.output,null)
  assert.equal(report.unbilledCalls,2)
  assert.equal(report.unpricedCalls,2)
  assert.equal(report.failedCalls,1)
  assert.equal(report.billedCny,null)
  assert.equal(report.summary.calls,14)
})

test('拒绝异常阶段、重复步号、缓存矛盾、伪造估价、字符串计数或异常金额',()=>{
  const data=fixture()
  const run=data[0].run
  const withRun=(delta:object)=>scoreReceipts([{...data[0],run:{...run,...delta}},...data.slice(1)],'B1')
  for(const change of [{elapsedMs:-1},{stage:30},{elapsedMs:'100'},{events:['270']},{events:[]},{events:[999]},
    {calls:null},{calls:[run.calls[0],run.calls[0]]},{calls:[[]]},{calls:[{}]}]) assert.throws(()=>withRun(change))
  const call:unknown[]=run.calls[0]
  for(const [index,value] of [[0,2],[1,-1],[2,10],[3,'10'],[4,-1],[5,3],[5,null],[6,9],[7,40],
    [8,null],[8,'0.0000280401'],[9,-1],[9,'1e3'],[9,'0.01']] as const)
    assert.throws(()=>withRun({calls:[call.with(index,value),run.calls[1]]}))
})
