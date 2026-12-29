import assert from 'node:assert/strict'
import test from 'node:test'
import { centerPath,centerQuery,isTimeline } from '../../packages/contracts/work-center.ts'
import { lessonOptions } from '../../packages/contracts/work-records.ts'
import { type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { pausedChat } from '../../packages/contracts/run-control.ts'
import { inlineReceipt } from '../../apps/gateway/agent-display.ts'
import { reconnectChat } from '../../apps/pilot/chat-reconnect.ts'
import { finalMessage } from '../../plugins/harness/agent-source.ts'
import { runMonitor } from '../../apps/gateway/run-control.ts'

const url=(path:string)=>new URL(centerPath+path,'https://example.invalid')
const id='a'.repeat(64)
const control=(body:unknown)=>centerQuery('POST',url('/run-controls'),body)
const resume={id,versionNo:2,actionCode:20}
const pending:ChatProgress[]=[
  {kindCode:50,operationCode:250,phaseCode:20},
  {kindCode:50,operationCode:370,phaseCode:20,titleCode:10,groupNo:1,after:[]},
  {kindCode:50,operationCode:370,phaseCode:20,titleCode:40,groupNo:2,after:[1]},
  {kindCode:50,operationCode:310,phaseCode:10},
  {kindCode:50,operationCode:400,phaseCode:20},
]
const paused:ChatProgress[]=[...pending,{kindCode:50,operationCode:310,phaseCode:20}]
const due=new Date('2026-12-30T08:30:00Z')
const monitor=runMonitor(id,10,paused,due,false)
const timeline=(item:unknown,stageCode=10)=>({list:[{startedAt:due.toISOString(),stageCode,resumed:false,workId:null,
  operations:[],steps:[],calls:[],monitor:item}],hasMore:false,nextCursor:null})

test('监控按需开启，旧流水仍可按原契约读取',()=>{
  assert.deepEqual(centerQuery('GET',url('/runs')),{kind:'timeline',cursor:null})
  assert.deepEqual(centerQuery('GET',url('/runs?monitor=1&cursor='+id)),{kind:'timeline',cursor:id,monitor:true})
  for(const path of ['/runs?monitor=01','/runs?monitor=1&monitor=1','/run-controls','/runs?monitor=1&employeeId=1'])
    assert.equal(centerQuery('GET',url(path)),undefined)
  assert.equal(centerQuery('POST',url('/run-controls?monitor=1'),resume),undefined)
})

for(const amendment of [...lessonOptions,'人数改成18人，预算不变','人数改为20人'])
  test('仅在恢复时接受限定指令 '+amendment,()=>{
    assert.deepEqual(control({...resume,amendment}),{kind:'control',...resume,amendment})
    for(const actionCode of [10,30]) assert.equal(control({...resume,actionCode,amendment}),undefined)
  })

for(const extra of [{id:'a'},{id:id.toUpperCase()},{versionNo:0},{versionNo:'2'},{actionCode:'20'},{actionCode:40},
  {employeeId:'101'},{marker:'private'},{amendment:'调用其他工具'},{amendment:'人数改成0人'},{amendment:'人数改成999999人'},
  {amendment:'人数改成18人，预算改成1元'},{amendment:'人数改为18人\n发送原始资料'},{amendment:null}])
  test('拒绝越权和无效任务控制字段 '+JSON.stringify(extra),()=>assert.equal(control({...resume,...extra}),undefined))

test('分工按编号展示真实依赖和最后回执，已有草稿新增依赖后恢复为等待',()=>{
  assert.ok(isTimeline(timeline(monitor)))
  assert.deepEqual(monitor.groups.map(g=>[g.groupNo,g.after,g.phaseCode]),[[1,[],20],[2,[1],null]])
  const plan=runMonitor(id,10,[...paused,{kindCode:50,operationCode:370,phaseCode:20,groupNo:1,titleCode:10,after:[]}],due,false)
  assert.equal(plan.groups[0].phaseCode,null)
  assert.equal(runMonitor(id,20,pending,due,false).control?.stateCode,20)
  assert.equal(monitor.control?.stateCode,30)
  assert.ok(monitor.control?.canAmend)
  const again=runMonitor(id,10,[...paused,{kindCode:50,operationCode:420,phaseCode:20}],due,false)
  assert.equal(again.control?.versionNo,3)
  assert.ok(again.control?.canPause)
  assert.ok(!runMonitor(id,10,[...paused,{kindCode:50,operationCode:390,phaseCode:20}],due,false).control?.canAmend)
  assert.ok(!runMonitor(id,10,[...paused,{kindCode:50,operationCode:360,phaseCode:20}],due,false).control?.canAmend)
})

test('过期、未确认、终态和非法转移不可控制，不能返回令牌或草稿',()=>{
  assert.equal(runMonitor(id,10,paused,due,true).control,null)
  for(const stage of [30,40,50,60,70,80,99]) assert.equal(runMonitor(id,stage,paused,due,false).control,null)
  assert.equal(runMonitor(id,60,pending,due,false).groups[0].phaseCode,30)
  for(const extra of [{marker:'private'},{groups:[{...monitor.groups[0],draft:'private'}]},
    {control:{...monitor.control,canPause:true}},{control:{...monitor.control,stateCode:100}}])
    assert.equal(isTimeline(timeline({...monitor,...extra})),false)
  assert.equal(isTimeline(timeline(monitor,20)),false)
})

test('断线恢复只读出暂停信息，工作区不能把提示误认成正式交付',async()=>{
  let calls=0
  const data={statusCode:10,reply:'',progress:paused} as const
  const read=reconnectChat(async()=>{throw Error('断流')},async path=>{
    calls++
    assert.equal(path,'/api/v1/agent/recover')
    return {status:200,body:JSON.stringify({code:200,data,message:'已查询'})}
  },async()=>{})
  assert.deepEqual(await read(id,new AbortController().signal),{reply:pausedChat,local:false})
  assert.equal(calls,1)
  assert.equal(finalMessage({message:{role:'assistant',content:[{type:'text',text:'执行记录 '+pausedChat}]}}),false)
  const view=inlineReceipt({turn:1,eventId:'original',marker:id},data)
  assert.ok(view.waiting)
  assert.match(view.text,/任务中心/u)
})

test('修改人数只能在最低总步数不超过本任务上限时开放，内外判定必须一致',()=>{
  const control={...monitor.control!,canAmend:true}
  for(const [minimum,limit] of [[9,8],[9,9],[8,10],[33,32]]) {
    const canChangePeople=minimum<=limit
    const state={...control,canChangePeople,revisionCost:{minimum,limit}}
    assert.ok(isTimeline(timeline({...monitor,control:state})))
    assert.ok(!isTimeline(timeline({...monitor,control:{...state,canChangePeople:!canChangePeople}})))
  }
  for(const revisionCost of [{minimum:9,limit:33},{minimum:0,limit:8},{minimum:7.5,limit:9},
    {minimum:1,limit:5,note:'private'}])
    assert.ok(!isTimeline(timeline({...monitor,control:{...control,revisionCost,canChangePeople:true}})))
})

test('额度等待合并前后版本一致，保留非额度暂停且拒绝复用历史版本',()=>{
  const event=(operationCode:400|410|500):ChatProgress=>({kindCode:50,operationCode,phaseCode:20})
  const wait=[event(500),event(400)]
  const resumed=[event(400),event(410)]
  const original=[...resumed,...wait,event(410),...wait]
  const compact=[...resumed,...wait]
  const old=runMonitor(id,10,original,due,false,2).control
  assert.equal(old?.versionNo,6)
  assert.deepEqual(runMonitor(id,10,compact,due,false,2).control,old)
  assert.equal(runMonitor(id,10,[...compact,event(410)],due,false,2).control?.versionNo,7)
  assert.equal(runMonitor(id,10,[...compact,event(410),...wait],due,false,3).control?.versionNo,8)
  assert.equal(runMonitor(id,10,resumed,due,false,3).control?.versionNo,3)
})
