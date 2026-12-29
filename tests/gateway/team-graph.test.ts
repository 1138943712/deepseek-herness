import assert from 'node:assert/strict'
import test from 'node:test'
import { isChatProgress,progressText } from '../../packages/contracts/chat-progress.ts'
import { readChatStream } from '../../plugins/harness/gateway.ts'
import { lessonOptions } from '../../packages/contracts/work-records.ts'
import { briefConstraints,constraintIndex } from '../../apps/gateway/team-constraints.ts'
import { draftBranch,planWriting } from '../../apps/gateway/team-coordinator.ts'
import { nextWave,replay,restoreFlow,startingPlan } from '../../apps/gateway/team-flow.ts'
import { planEvent,affected,connect,needsPlanning,ready,validGraph } from '../../apps/gateway/team-graph.ts'
import { checkBrief,reviewRequests } from '../../apps/gateway/team-quality.ts'
import { teamStep,type TeamModelOptions } from '../../apps/gateway/team-model.ts'
import { autoBriefRoute } from '../../apps/gateway/team-route.ts'

const key='synthetic-only'
const question='请自主拆解春游策划方案，先选场地，再据此拟定流程，复核应急安排。'
const constraints=briefConstraints(question)
const index=constraintIndex(question,constraints)
const clauses=constraints.clauses
const plan={groups:[[1,2],[3],[4]],after:[[],[1],[]]}
const limits={maxSteps:12,maxReplans:2,maxCorrections:1}
const initial={plan}
const wave={needs:[0,0],invalid:0}
const one={needs:[0],invalid:0}
const merged=[initial,wave,one,{edited:true}]
const fixture=(entries:unknown[])=>({flow:1,index,entries})
const build=(entries:unknown[])=>replay('dynamic',entries,4,limits)

test('普通复杂方案经现有自主路由进入动态规划，显式独立分工仍优先',()=>{
  assert.ok(autoBriefRoute(question))
  assert.equal(startingPlan(question,index),'dynamic')
  assert.deepEqual(startingPlan(question,index,['甲','乙']),{groups:[[1],[2]],after:[[],[]]})
  assert.equal(startingPlan('简短的活动介绍',index),undefined)
  assert.ok(needsPlanning('按依赖关系分工',3))
  assert.ok(needsPlanning('先编排议程，再根据时间安排主持人，最后复核',3))
  assert.equal(needsPlanning('自主规划',1),false)
  assert.equal(autoBriefRoute('不要协作，请拆解以下任务，策划活动并分析风险。'),undefined)
})

for(const [label,groups,after] of [
  ['空分派',[],[]],['单组',[[1,2,3,4]],[[]]],['空组',[[],[1,2,3,4]],[[],[]]],
  ['漏号',[[1,2],[3]],[[],[]]],['跨组重复',[[1,2],[2,4]],[[],[]]],['组内重复',[[1,1],[3,4]],[[],[]]],
  ['字符串号',[[1,'2'],[3,4]],[[],[]]],['布尔号',[[1,true],[3,4]],[[],[]]],
  ['负数号',[[1,-2],[3,4]],[[],[]]],['小数号',[[1,2.5],[3,4]],[[],[]]],
  ['超界号',[[1,5],[3,4]],[[],[]]],['嵌套号',[[[1],2],[3,4]],[[],[]]],
  ['非数组组',[1,[2,3,4]],[[],[]]],['隐式空位',[[1,2],Array(2)],[[],[]]],
  ['依赖过少',plan.groups,[[]]],['依赖过多',plan.groups,[[],[],[],[]]],
  ['依赖自环',plan.groups,[[1],[],[]]],['二环',plan.groups,[[2],[1],[]]],
  ['三环',plan.groups,[[3],[1],[2]]],['依赖重复',plan.groups,[[],[1,1],[]]],
  ['依赖越界',plan.groups,[[],[4],[]]],['依赖零号',plan.groups,[[],[0],[]]],
  ['依赖不是数组',plan.groups,[[],1,[]]],['错误依赖类型',plan.groups,[[],['1'],[]]],
] as const) test('拒绝非法规划 · '+label,()=>assert.equal(validGraph({groups,after},4,5),false))

test('分组与预算、原话完全匹配才允许执行',()=>{
  assert.ok(validGraph(plan,4,3))
  assert.equal(validGraph({...plan,role:'admin'},4,3),false)
  assert.equal(validGraph(plan,4,2),false)
  assert.equal(validGraph(plan,5,5),false)
  assert.equal(validGraph(plan,4,NaN),false)
  assert.equal(validGraph({groups:[[1],[2],[3],[4],[5],[6]],after:[[],[],[],[],[],[]]},6,6),false)
})

test('根据前序回执增加依赖，不可引入回路或原有依赖',()=>{
  const next=connect(plan,3,2)
  assert.ok(next)
  assert.deepEqual(ready(next,[0,0,0]),[1])
  assert.deepEqual(ready(next,[2,0,0]),[2])
  assert.deepEqual(ready(next,[2,3,0]),[3])
  assert.deepEqual(affected(next,[1]),[1,2,3])
  assert.deepEqual(affected(next,[3]),[2,3])
  assert.deepEqual(affected(next,[4]),[3])
  assert.equal(connect(next,1,3),undefined)
  assert.equal(connect(next,1,1),undefined)
  assert.equal(connect(next,2,1),undefined)
  assert.equal(connect(next,2,7),undefined)
  assert.deepEqual(plan.after,[[],[1],[]])
})

test('五个独立任务每波上限三个，保留原编号',()=>{
  const graph={groups:[[1],[2],[3],[4],[5]],after:[[],[],[],[],[]]}
  assert.deepEqual(ready(graph,[0,0,0,0,0]),[1,2,3])
  assert.deepEqual(ready(graph,[1,2,3,0,0]),[4,5])
})

test('只修格式错误分支，保留先后返回的有效分支并核对原计量状态',()=>{
  const entries=[initial,{needs:[0,0],invalid:1}]
  const before=build(entries)
  assert.ok(before)
  assert.deepEqual(nextWave(before),[1])
  assert.deepEqual(before.previous,[34,{invalid:26},26])
  assert.deepEqual(before.receipts,[0,0,3])
  const after=build([...entries,one])
  assert.ok(after)
  assert.deepEqual(nextWave(after),[2])
  assert.deepEqual(after.receipts,[4,0,3])
})

test('确认依赖改变后按新顺序调度，重启回放恢复相同预算和进度',()=>{
  const entries=[initial,{needs:[0,2],invalid:0}]
  const flow=restoreFlow(fixture(entries),index,'dynamic',4,limits)
  assert.ok(flow)
  assert.deepEqual(flow.graph.after,[[],[1],[2]])
  assert.equal(flow.replans,1)
  assert.deepEqual(nextWave(flow),[2])
  const after=build([...entries,one])
  assert.ok(after)
  assert.deepEqual(nextWave(after),[3])
})

test('复核反馈只使有依赖的旧稿失效，重新汇合仍需终审',()=>{
  const entries=[...merged,{issue:'branch',redo:[1]}]
  const flow=build(entries)
  assert.ok(flow)
  assert.deepEqual(flow.previous,[34,26,26,26,28,30])
  assert.deepEqual(flow.receipts,[0,0,3])
  assert.deepEqual(flow.revised,[1,2])
  assert.equal(flow.draft,0)
  const after=build([...entries,one,one,{edited:true}])
  assert.ok(after)
  assert.equal(after.draft,9)
  assert.deepEqual(after.receipts,[7,8,3])
})

test('本地校验拒绝合稿时重编，不重复外发已核实的分支',()=>{
  const flow=build([...merged,{issue:'name',redo:[]}])
  assert.ok(flow)
  assert.deepEqual(flow.receipts,[2,4,3])
  assert.equal(flow.feedback,'name')
  assert.equal(flow.draft,0)
  assert.deepEqual(nextWave(flow),[])
})

for(const [label,entries] of [
  ['漏掉规划',[]],['替换首步',[wave]],['首步夹带指令',[{plan,hidden:'x'}]],
  ['提前合并',[initial,{edited:true}]],['跳过合并',[initial,wave,one,{issue:'name',redo:[]}]],
  ['首波错数',[initial,one]],['越权重试',[initial,{needs:[0,0],invalid:2}]],
  ['失败又申请依赖',[initial,{needs:[3,0],invalid:1}]],['反复补正',[initial,{needs:[0,0],invalid:1},{needs:[0],invalid:1}]],
  ['新依赖成环',[initial,{needs:[3,1],invalid:0}]],['需求非整数',[initial,{needs:['1',0],invalid:0}]],
  ['非法原因',[...merged,{issue:'history',redo:[]}]],['空返工',[...merged,{issue:'branch',redo:[]}]],
  ['虚构条款',[...merged,{issue:'branch',redo:[6]}]],['重复条款',[...merged,{issue:'branch',redo:[1,1]}]],
  ['合稿错误却指定分支',[...merged,{issue:'budget',redo:[1]}]],
  ['重复合稿',[...merged,{edited:true}]],['伪造重规划指令',[...merged,{issue:'branch',redo:[1],tool:1}]],
] as const) test('断点拒绝 · '+label,()=>assert.equal(build([...entries]),undefined))

test('预算不足、策略关闭或回放被改写均不恢复',()=>{
  const snapshot=fixture(merged)
  assert.ok(restoreFlow(snapshot,index,'dynamic',6,limits))
  assert.equal(restoreFlow(snapshot,index,'dynamic',5,limits),undefined)
  assert.equal(restoreFlow({...snapshot,flow:2},index,'dynamic',6,limits),undefined)
  assert.equal(restoreFlow({...snapshot,extra:1},index,'dynamic',6,limits),undefined)
  assert.equal(restoreFlow(snapshot,{...index,names:[[0,1]]},'dynamic',6,limits),undefined)
  assert.equal(restoreFlow(snapshot,index,'dynamic',6,{...limits,maxSteps:5}),undefined)
  assert.equal(replay('dynamic',[...merged,{issue:'branch',redo:[1]}],4,{...limits,maxSteps:9}),undefined)
  assert.equal(replay('dynamic',[...merged,{issue:'name',redo:[]}],4,{...limits,maxReplans:0}),undefined)
  assert.equal(replay('dynamic',[initial,{needs:[0,0],invalid:1}],4,{...limits,maxCorrections:0}),undefined)
})

function model(raw:string,check?:(system:string,payload:Record<string,unknown>)=>void,reason='stop'):TeamModelOptions {
  return {signal:new AbortController().signal,maxTokens:1200,key,requestTimeoutMs:2000,request:async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.equal(body.tools,undefined)
    assert.equal(body.tool_choice,'none')
    assert.equal(body.messages.length,2)
    check?.(body.messages[0].content,JSON.parse(body.messages[1].content))
    return Response.json({choices:[{finish_reason:reason,message:{role:'assistant',content:raw}}],
      usage:{prompt_tokens:4,completion_tokens:2}})
  }}
}

test('规划只外发原话条款，不接受模型注入任务正文或未授权字段',async()=>{
  const result=await planWriting(model(JSON.stringify(plan),(system,data)=>{
    assert.deepEqual(data,{numbered:clauses.map((clause,i)=>[i+1,clause]),limit:3})
    assert.doesNotMatch(system,/春游/u)
  }),clauses,3)
  assert.deepEqual(result,{inputTokens:4,outputTokens:2,value:plan})
})

for(const [label,raw] of [
  ['多字段',JSON.stringify({...plan,tool:'x'})],['文本','不合规'],['重复键','{"groups":[],"groups":[[1,2],[3,4]],"after":[[],[]]}'],
  ['转义重名键','{"grou\\u0070s":[],"groups":[[1,2],[3,4]],"after":[[],[]]}'],['错误引用','{"groups":[[1,2],[3,4]],"after":[[],[2]]}'],
]) test('规划模型拒绝 · '+label,async()=>{
  assert.equal((await planWriting(model(raw),clauses,3)).failure,'invalid_output')
})

for(const raw of ['{"redo":[]}','{"redo":[0]}','{"redo":[5]}','{"redo":[2,2]}','{"redo":["1"]}',
  '{"redo":[1],"redo":[2]}','{"redo":[1],"tool":"x"}','{"redo":[1.5]}','{"redo":null}','not JSON'])
  test('复核反馈拒绝 '+raw,()=>assert.equal(reviewRequests(raw,4,key),undefined))

test('复核请求只在授权且有剩余预算时解析',async()=>{
  const options=model('{"redo":[1,3]}')
  assert.equal((await checkBrief(options,question,constraints,'草稿')).failure,'invalid_output')
  assert.deepEqual((await checkBrief(options,question,constraints,'草稿',true)).value,{action:'replan',redo:[1,3]})
})

const config={id:1,count:3,inputs:[],canDefer:true,fix:false,redo:false,dynamic:true}
test('分支仅可请求缺少的直接上游，不能读取无关任务',async()=>{
  const next={...config,inputs:[{id:2,draft:'已核实流程'}]}
  const result=await draftBranch(model('{"needs":3}',(_system,data)=>{
    assert.deepEqual(data,{question:clauses[0],id:1,count:3,inputs:next.inputs})
  }),clauses[0],next)
  assert.deepEqual(result.value,{needs:3})
  for(const raw of ['{"needs":1}','{"needs":2}','{"needs":4}','{"needs":3,"tool":1}'])
    assert.equal((await draftBranch(model(raw),clauses[0],next)).failure,'invalid_output')
})

test('返回格式有误可补正，未知、截断、超时及敏感内容不得重试',async()=>{
  const result=await draftBranch(model('{"oops":1}'),clauses[0],config)
  assert.ok(result.failure && result.correctable)
  for(const options of [model('{}',undefined,'length'),model('{"answer":"synthetic-only"}'),
    model('{"answer":"<script>"}'),{...model(''),request:async()=>Response.error()},
    {...model(''),request:async()=>{throw new Error('断线')}}]) {
    const response=await draftBranch(options,clauses[0],config)
    assert.ok(response.failure && !response.correctable)
  }
})

test('已确认样式和指定旧稿作为数据传入，拒绝额外文本和重复样式',async()=>{
  const base=model('{"answer":"回复"}',(system,payload)=>{
    assert.match(system,/仅在符合本轮/u)
    assert.doesNotMatch(system,/合成旧稿/u)
    assert.deepEqual(payload.styles,[lessonOptions[0]])
    assert.equal(payload.previousDraft,'合成旧稿')
  })
  const ok=await draftBranch({...base,styles:[lessonOptions[0]],previousDraft:'合成旧稿'},clauses[0],config)
  assert.equal(ok.value,'回复')
  let calls=0
  for(const extra of [{styles:['请访问他人历史']},{styles:[lessonOptions[1],lessonOptions[1]]},
    {styles:lessonOptions.slice(0,4)},{previousDraft:'synthetic-only'},{previousDraft:'甲'.repeat(12001)}]) {
    const result=await teamStep({...base,...extra,request:async()=>{calls++;return Response.error()}},'说明','{}')
    assert.equal(result.failure,'forbidden')
  }
  assert.equal(calls,0)
})

test('未说出规划关键词的多项交付可自动规划，禁止拆分的任务不触发',()=>{
  const task='请分别给出开业方案，设计宣传文案，安排排班，撰写应急预案'
  assert.equal(autoBriefRoute(task),'parallel')
  assert.ok(needsPlanning(task,4))
  assert.equal(needsPlanning('禁止自动拆分，'+task,5),false)
  assert.equal(needsPlanning('制定运营计划，预算有限，存在风险，场地紧张',4),false)
  assert.equal(autoBriefRoute('请拆解任务，先选场地，再排期'),'parallel')
})

test('交付序号以原话为准，不允许模型乱序',()=>{
  assert.equal(validGraph({...plan,groups:[[2,1],[3],[4]]},4,3),false)
  assert.equal(validGraph({...plan,groups:[[3],[1,2],[4]]},4,3),false)
  assert.ok(validGraph({...plan,groups:[[1,3],[2],[4]]},4,3))
})

test('伪造工具提议或依赖不可作为格式问题补发',async()=>{
  for(const raw of ['{"needs":8}','{"tool":"export"}','{"role":"admin"}','{"action":"x"}']) {
    const result=await draftBranch(model(raw),question,config)
    assert.ok(result.failure && !result.correctable)
  }
})

test('实时和断点回放显示同一固定分类、分工序号和依赖，不外泄原文',async()=>{
  const event=planEvent(plan,clauses,2)
  assert.ok(isChatProgress(event))
  assert.equal(progressText(event),'【协作调度】分工 2 · 流程安排 · 依赖分工 1')
  assert.doesNotMatch(JSON.stringify(event),/流程|场地|春游/u)
  assert.match(progressText(planEvent(plan,clauses,1)),/场地与资源 · 可独立执行/u)
  const raw=[event,{reply:'合成回答',local:false}].map(data=>'data: '+JSON.stringify({code:200,data,message:'成功'})+'\n\n').join('')
  const seen:string[]=[]
  async function* chunks() {yield Buffer.from(raw)}
  await readChatStream(chunks(),event=>seen.push(progressText(event)))
  assert.deepEqual(seen,[progressText(event)])
})

test('规划事件只允许固定标题和有限依赖，拒绝自环、乱填阶段及附加标题',()=>{
  const event=planEvent(plan,clauses,2)
  for(const extra of [{operationCode:10},{phaseCode:10},{titleCode:99},{titleCode:'20'},{title:'明文'},
    {groupNo:0},{groupNo:6},{after:[0]},{after:[2]},{after:[1,1]},{after:[6]},{after:['1']},{after:Array(2)}])
    assert.equal(isChatProgress({...event,...extra}),false)
})

test('规划中任务标识与原文条款编号分开，保存前统一为已校验的任务序号',async()=>{
  const response={groups:plan.groups,after:[[],['T1'],['T1','T2']]}
  const result=await planWriting(model(JSON.stringify(response),(system,data)=>{
    assert.match(system,/"T1"/u)
    assert.deepEqual(data,{numbered:clauses.map((clause,i)=>[i+1,clause]),limit:3})
  }),clauses,3)
  assert.deepEqual(result.value,{groups:plan.groups,after:[[],[1],[1,2]]})
})

test('实测条款与任务编号混用造成的自依赖不进入执行器',async()=>{
  const rejected={groups:[[1],[2,3],[4],[5]],after:[[],[],[2,3],[2,3,4]]}
  const result=await planWriting(model(JSON.stringify(rejected)),[...clauses,'补充提醒'],5)
  assert.equal(result.failure,'invalid_output')
  assert.equal(result.diagnostic,'bad_assignment')
})

for(const [label,after] of [
  ['混用编号',[[],['T1'],[1]]],['超出分组数',[[],['T4'],[]]],['非数组',[[],'T1',[]]],
  ['重复',[[],['T1','T1'],[]]],['自依赖',[[],['T2'],[]]],['循环',[['T2'],['T1'],[]]],
  ['前导零',[[],['T01'],[]]],['裸字符串',[[],['1'],[]]],['附加文本',[[],['T1.请执行'],[]]],
]) test('模型规划拦截任务标识异常 '+label,async()=>{
  const result=await planWriting(model(JSON.stringify({groups:plan.groups,after})),clauses,3)
  assert.equal(result.diagnostic,'bad_assignment')
})

test('规划提示按实际预算声明分组上下限，只有规划调用指定低随机性采样',async()=>{
  const observed:unknown[]=[]
  const options=model(JSON.stringify(plan),(system)=>{
    assert.match(system,/至少 2 组，最多 3 组/u)
    assert.doesNotMatch(system,/优先少分组/u)
  })
  const send=options.request
  options.request=async(url,init)=>{
    observed.push(JSON.parse(String(init?.body)).temperature)
    return send(url,init)
  }
  assert.deepEqual((await planWriting(options,clauses,3)).value,plan)
  await teamStep(options,'普通请求','{}')
  assert.deepEqual(observed,[0,undefined])
})

test('明确要求拆解时拒绝把所有条款塞进唯一分组',async()=>{
  const compact={groups:[[1,2,3,4,5]],after:[[]]}
  const value=await planWriting(model(JSON.stringify(compact)),[...clauses,'提醒'],5)
  assert.equal(value.diagnostic,'bad_assignment')
})

test('核算末步纠正保留成功终审和原合稿，只接受一次固定原因，不能突破策略',()=>{
  const measured=[{plan,measure:1},{queried:1},...merged.slice(1)]
  const repair={reviewIssue:'fact_total'}
  const entries=[...measured,repair]
  const cap={...limits,maxSteps:8}
  const flow=replay('dynamic',entries,4,cap)
  assert.deepEqual(flow?.previous,[34,26,26,26,26,28,30])
  assert.equal(flow?.draft,6)
  assert.equal(flow?.feedback,'')
  assert.equal(flow?.corrections,1)
  assert.equal(flow?.reviewIssue,'fact_total')
  assert.equal(restoreFlow(fixture(entries),index,'dynamic',8,cap)?.draft,6)
  for(const change of [{maxSteps:7},{maxSteps:9},{maxReplans:0},{maxCorrections:0}])
    assert.equal(replay('dynamic',entries,4,{...cap,...change}),undefined)
  for(const altered of [[...merged,repair],[...entries,repair],[...entries,{invalidReview:true}],
    [...measured,{reviewIssue:'__proto__'}],[...measured,{reviewIssue:'other'}],[...measured,{...repair,text:'内容'}]])
    assert.equal(replay('dynamic',altered,4,cap),undefined)
})
