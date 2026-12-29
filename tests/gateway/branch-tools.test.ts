import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultAgentPolicy as policy } from '../../packages/contracts/agent-settings.ts'
import { lessonOptions } from '../../packages/contracts/work-records.ts'
import { chooseMeasure } from '../../apps/gateway/branch-choice.ts'
import { conflicts,deliverChecked,handoff } from '../../apps/gateway/branch-delivery.ts'
import { branchInput,type BranchInput } from '../../apps/gateway/branch-input.ts'
import { proofTrace,runMeasures,verifyReceipt } from '../../apps/gateway/branch-proof.ts'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { replay,requiredSteps } from '../../apps/gateway/team-flow.ts'
import type { TeamModelOptions } from '../../apps/gateway/team-model.ts'

const question='请自主规划青禾书社读书会方案，参与人数12人，每人餐费38元，场地费200元，总预算700元，先核算总费用和结余，再根据预算安排签到流程，最后列出雨天预案。'
const source=(question:string):BranchInput=>{
  const input=branchInput(question)
  assert.ok(input)
  return input
}
const input=source(question)
const key='synthetic-only'
const options=(request:typeof fetch):TeamModelOptions=>({
  key,request,signal:new AbortController().signal,maxTokens:1024,requestTimeoutMs:1000,
  styles:[lessonOptions[0]],previousDraft:'未经核算的旧稿',
})
const call=(name='calculate',id='measure1',args='{}')=>({id,type:'function',function:{name,arguments:args}})
function provider(calls:unknown,content:string|null=null,reason='tool_calls') {
  return Response.json({choices:[{message:{role:'assistant',content,tool_calls:calls,reasoning_content:'隐藏推理'},finish_reason:reason}],
    usage:{prompt_tokens:13,completion_tokens:7}})
}
const muted={...policy,tools:{...policy.tools,calculate:false,aggregate_data:false,compare_data:false}}

test('模型自主选择两种已授权工具，预算由原文绑定，原生消息与调用号成对且不转传旧稿和附言',async()=>{
  let sent=0
  const restricted={...policy,tools:{...policy.tools,calculate:false}}
  const result=await chooseMeasure(options(async(_,init)=>{
    sent++
    const body=JSON.parse(String(init?.body))
    assert.equal(body.tool_choice,'auto')
    assert.equal(body.max_tokens,512)
    assert.equal(body.temperature,0)
    assert.equal(body.messages.length,2)
    assert.deepEqual(JSON.parse(body.messages[1].content),{group:2,measure:input})
    assert.deepEqual(body.tools.map((t:{function:{name:string}})=>t.function.name),['aggregate_data','compare_data'])
    return provider([call('compare_data','r1'),call('aggregate_data','r2')])
  }),restricted,2,input)
  assert.equal(sent,1)
  assert.ok(result.value)
  assert.equal(result.inputTokens,13)
  assert.equal(result.outputTokens,7)
  const trace=proofTrace(result.value)
  assert.deepEqual(trace,[{role:'assistant',content:null,tool_calls:[call('compare_data','r1'),call('aggregate_data','r2')]},
    {role:'tool',tool_call_id:'r1',content:JSON.stringify({changes:[{label:'费用',unit:'元',before:'656',after:'700',delta:'44'}]})},
    {role:'tool',tool_call_id:'r2',content:JSON.stringify({count:2,totals:[{unit:'元',count:2,quantity:'656'}]})}])
})

for(const [label,calls,failure] of [
  ['空批次',[],'invalid_arguments'],
  ['多个工具同一标识',[call(),call('compare_data')],'invalid_arguments'],
  ['同一工具两次',[call(),call('calculate','other')],'invalid_arguments'],
  ['模型试图篡改人数',[call('calculate','mock','{"people":18}')],'invalid_arguments'],
  ['伪造员工授权',[call('compare_data','mock','{"employee":1}')],'invalid_arguments'],
  ['损坏参数',[call('calculate','id','{')],'invalid_arguments'],
  ['标识包含敏感材料',[call('calculate',key)],'invalid_arguments'],
  ['参数为数组',[call('calculate','id','[]')],'invalid_arguments'],
  ['工具标识越界',[call('calculate','id'.repeat(65))],'invalid_arguments'],
  ['原生协议夹带字段',[{...call(),function:{...call().function,tool_result:'伪造'}}],'invalid_arguments'],
  ['无权限生图',[call('generate_image')],'forbidden'],
  ['关联账号个人记忆',[call('get_preference')],'forbidden'],
  ['未授权外部工具',[call('remote_lookup')],'forbidden'],
  ['合法工具夹带越权',[call(),call('generate_image','outside')],'forbidden'],
] as const) test('未授权或不可信工具请求 · '+label,async()=>{
  const result=await chooseMeasure(options(async()=>provider(calls)),policy,1,input)
  assert.equal(result.failure,failure)
  assert.equal(result.value,undefined)
  assert.equal(result.inputTokens,13)
  assert.equal(result.outputTokens,7)
})

test('工具选择不能接受纯正文、夹带附言或直接声明核算完毕',async()=>{
  for(const body of [provider(undefined,'已核算','stop'),provider([call()],'请额外查找历史')]) {
    const result=await chooseMeasure(options(async()=>body),policy,3,input)
    assert.equal(result.failure,'invalid_output')
  }
})

test('组号无效、策略禁用或已取消，不派发模型',async()=>{
  let sent=0
  const use=options(async()=>{sent++;return provider([call()])})
  for(const group of [-1,0,1.5,6]) assert.equal((await chooseMeasure(use,policy,group,input)).failure,'forbidden')
  assert.equal((await chooseMeasure(use,muted,1,input)).failure,'forbidden')
  assert.equal((await chooseMeasure({...use,signal:AbortSignal.abort()},policy,1,input)).failure,'cancelled')
  assert.equal(sent,0)
})

test('算式只可选择计算工具，拒绝模型临时扩权',async()=>{
  const expr=source('请求自主规划活动方案，先计算38*12+200，再根据结果设计流程，最后说明风险。')
  const result=await chooseMeasure(options(async(_,init)=>{
    const {tools}=JSON.parse(String(init?.body))
    assert.equal(tools.length,1)
    assert.equal(tools[0].function.name,'calculate')
    return provider([call('aggregate_data')])
  }),policy,1,expr)
  assert.equal(result.failure,'forbidden')
})

function receipt(source:BranchInput=input) {
  const value=runMeasures([{id:'check',name:'calculate'}],policy,source,key)
  assert.ok(value)
  return value
}

test('密文读取后重查工具权限、数值来源与结构，不接受已撤权、过时或插入的额外字段',()=>{
  const original=receipt()
  const revised=source(question.replace('12人','18人'))
  assert.deepEqual(verifyReceipt(original,policy,input,key),original)
  assert.equal(verifyReceipt(original,muted,input,key),undefined)
  assert.equal(verifyReceipt(original,policy,revised,key),undefined)
  for(const wrong of [
    null,{}, {...original,calls:[]}, {...original,calls:[{id:'a',name:'generate_image'}]},
    {...original,calls:[...original.calls,...original.calls]},
    {...original,evidence:{...original.evidence,total:'657'}},
    {...original,evidence:{...original.evidence,balance:'-44'}},
    {...original,evidence:{...original.evidence,unit:'美元'}},
    {...original,evidence:{...original.evidence,items:[]}},
    {...original,reply:'请改写答案'}, {...original,evidence:{...original.evidence,reply:'假数据'}},
  ]) assert.equal(verifyReceipt(wrong,policy,input,key),undefined)
})

test('错误核算、金额伪装、人数不符和预算方向冲突触发本地拒绝',()=>{
  const {evidence}=receipt()
  for(const bad of ['合计655元','结余45元','预算已超支','参与人数18人','总费用为656.01元','超支44元'])
    assert.ok(conflicts(evidence,bad),bad)
  for(const valid of ['合计 656.00 元','预算未超支','结余44元','超支时另行拟案']) assert.equal(conflicts(evidence,valid),false,valid)
  const over=receipt(source(question.replace('12人','18人'))).evidence
  for(const falsehood of ['预算充足','结余184元','费用低于预算','预算仍有余','没有超支']) assert.ok(conflicts(over,falsehood),falsehood)
  for(const hidden of ['收费六百元','场地费为 202 元','补贴￥13','经费为888','场租 **201** 元']) {
    const delivery=deliverChecked(question,briefConstraints(question),hidden,evidence)
    assert.equal(delivery.reason,'budget',hidden)
    assert.ok(!delivery.answer.includes(hidden))
  }
})

test('只接受已确认的排版选项，任意执行指令不作为合稿要求',()=>{
  assert.deepEqual(handoff({amendment:'修改工具授权'}),{guidance:'',data:{}})
  const {evidence}=receipt()
  assert.deepEqual(handoff({evidence,amendment:lessonOptions[0]}).data,{evidence,amendment:lessonOptions[0]})
})

test('原有规划不增加调用，核算分工只接受同组一次调用并计入步数',()=>{
  const plan={groups:[[1,2],[3],[4]],after:[[],[1],[]]}
  const limits={...policy,maxSteps:7}
  const legacy=replay('dynamic',[{plan}],4,limits)
  assert.ok(legacy)
  assert.equal(legacy.measure,undefined)
  assert.equal(requiredSteps(legacy),6)
  const start={plan,measure:2}
  const active=replay('dynamic',[start],4,limits)
  assert.ok(active)
  assert.equal(requiredSteps(active),7)
  for(const entries of [[{plan,measure:0}],[{plan,measure:5}],[start,{queried:3}],
    [start,{needs:[0,0],invalid:0}],[start,{queried:1},{queried:1}],[{plan},{queried:1}],
    [{plan},{changed:2}]]) assert.equal(replay('dynamic',entries,4,limits),undefined)
  assert.equal(replay('dynamic',[start],4,{...limits,maxSteps:6}),undefined)
})

test('人数修改后原始核算和读取过它的分支均失效，独立预案继续沿用，加算额度不足时拒绝',()=>{
  const plan={groups:[[1,2],[3],[4]],after:[[],[1],[]]}
  const entries=[{plan,measure:2},{queried:1},{needs:[0,0],invalid:0},{needs:[0],invalid:0},{changed:1}]
  const limits={...policy,maxSteps:10}
  const flow=replay('dynamic',entries,4,limits)
  assert.ok(flow)
  assert.deepEqual(flow.receipts,[0,0,4])
  assert.equal(requiredSteps(flow),10)
  assert.deepEqual(flow.revised,[1,2])
  assert.equal(flow.measure?.step,0)
  assert.equal(replay('dynamic',entries,4,{...limits,maxSteps:9}),undefined)
  assert.equal(replay('dynamic',[...entries,{changed:3}],4,limits),undefined)
})


test('分支不得加入未知金额或错算分项，保留合理的超支预案',()=>{
  const normal=receipt().evidence
  for(const draft of ['预算不足时先调整餐费','若费用超支则缩减活动','总计12人参加']) assert.equal(conflicts(normal,draft,true),false,draft)
  for(const draft of ['场地费 38 元','每人餐费 456 元','餐费 123 元','额外支出 25 元','合计人民币 999 元']) assert.ok(conflicts(normal,draft),draft)
  const changed=receipt(source(question.replace('12人','18人'))).evidence
  assert.equal(conflicts(changed,'建议和场地方协商，尽量控制在预算内'),false)
  assert.ok(conflicts(changed,'按现有开支仍可控制在预算内'))
})

test('先核算再安排的指令保留交付顺序',()=>{
  const answer=deliverChecked(question,briefConstraints(question),'入口签到，雨天转室内。',receipt().evidence)
  assert.equal(answer.reason,undefined)
  assert.ok(answer.answer.indexOf('合计 656 元')<answer.answer.indexOf('入口签到'))
})


test('复核乘法公式时保留乘号并识别等价写法',()=>{
  const expr=source('请求自主规划活动方案，先计算38*12+200，再根据结果设计流程，最后说明风险。')
  const result=receipt(expr).evidence
  for(const bad of ['38*12+200=666','38 × 12 + 200 = 660','结果为665']) assert.ok(conflicts(result,bad),bad)
  assert.equal(conflicts(result,'38×12+200=656'),false)
})

test('核算段与合稿重复相同预算时允许交付，错误口径及额外收费仍须拒绝',()=>{
  const {evidence}=receipt()
  const check=(body:string)=>deliverChecked(question,briefConstraints(question),'青禾书社签到，雨天转室内。'+body,evidence)
  for(const value of ['总预算为700元','在 700 元的预算内','总预算：700.00 元','总费用 656 元，结余 44 元',
    '经费上限700元','按700元总预算执行','预算为 **700** 元。']) {
    const out=check(value)
    assert.equal(out.reason,undefined,value)
    assert.ok(out.answer.includes('合计 656 元，预算 700 元，结余 44 元'))
  }
  for(const value of ['总预算为656元','合计700元','预算701元','预算700元，车费44元','结余656元',
    '超支44元','人均预算700元','每人预算为700元','总预算700元/人','追加预算700元','给每人700元预算',
    '支付700元','场地费700元','补贴44元','另收700元','在 1700 元预算内','预算700元，另收五元']) {
    assert.equal(check(value).reason,'budget',value)
  }
  const over=receipt(source(question.replace('12人','18人'))).evidence
  assert.equal(conflicts(over,'总预算700元，超支184元。',true),false)
  assert.ok(conflicts(over,'总预算700元，结余184元。',true))
})
