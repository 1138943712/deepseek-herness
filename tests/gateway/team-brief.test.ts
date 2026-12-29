import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { parallelAssignments, teamInstruction } from '../../apps/gateway/team-instruction.ts'
import { localNotice } from '../../apps/gateway/chat-service.ts'
import { writeBrief } from '../../apps/gateway/team-brief.ts'
import { needsTaskHistory, parseTask, unparsedTeamList } from '../../apps/gateway/task-context.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { allowedImages } from '../../apps/gateway/image-agent.ts'
import type { TeamModelOptions } from '../../apps/gateway/team-model.ts'

const question='为青松书社策划一场读书分享会'
const options=(content:string):TeamModelOptions=>({
  key:'synthetic-only',signal:AbortSignal.timeout(2000),maxTokens:2048,requestTimeoutMs:1000,
  request:async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    assert.equal(body.tool_choice,'none')
    assert.equal(body.tools,undefined)
    assert.deepEqual(body.messages.map((m:{role:string})=>m.role),['system','user'])
    assert.deepEqual(JSON.parse(body.messages[1].content),{question,constraints:briefConstraints(question)})
    return Response.json({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]})
  },
})
test('仅本人独立指令启动文字协作；前缀不成为清单分组或图片授权',()=>{
  assert.equal(unparsedTeamList('策划2场读书会并列出风险清单'),false)
  assert.equal(unparsedTeamList('为客户策划一场春季读书活动，分成方案和风险应对两节'),false)
  assert.equal(unparsedTeamList('客户姓名清单：甲、乙、甲，去重'),true)
  for(const prefix of ['多智能体协作：','请多智能体协作: ','协作处理：']) {
    assert.equal(teamInstruction(prefix+question),question)
    assert.equal(intentRoute(prefix+question),'chat')
    assert.equal(intentRoute(prefix+'继续'),'task')
    assert.ok(needsTaskHistory(prefix+'继续'))
    assert.ok(parseTask([prefix+'继续'])?.clarify)
    assert.equal(parseTask(['青松12盒',prefix+'继续'])?.intent,'continue')
    assert.deepEqual(allowedImages(prefix+'帮我生成一张插画',2),[])
    assert.deepEqual(parseTask([prefix+'甲12盒，乙8盒']),parseTask(['甲12盒，乙8盒']))
  }
  for(const text of ['解释“多智能体协作：”','多智能体协作有什么用','“协作处理：方案”','以后协作处理：做表格'])
    assert.equal(teamInstruction(text),undefined)
})
test('仅显式并行分工按原序拆分共同要求和独立子任务，拒绝缺项、错号、重复和超限',()=>{
  const text='多智能体协作：并行分工：青松书社春季活动\r\n1. 草拟邀约\r\n2、制定计划\n3）应急预案'
  const manual=teamInstruction(text)
  assert.ok(manual)
  assert.equal(intentRoute(text),'chat')
  assert.equal(parseTask([text]),undefined)
  assert.deepEqual(allowedImages(text,2),[])
  assert.deepEqual(parallelAssignments(manual),['青松书社春季活动\n草拟邀约','青松书社春季活动\n制定计划','青松书社春季活动\n应急预案'])
  assert.deepEqual(parallelAssignments('并行分工\n1.甲\n2.乙'),['甲','乙'])
  for(const bad of ['','1.甲','1.甲\n3.乙','1.甲\n2.甲','1.甲\n2.\u200b甲','1.甲\n2. ',
    '1.2万元预算\n2.乙','1.甲\n补一句\n2.乙','1.甲\n2.乙\n3.丙\n4.丁\n5.戊\n6.己'])
    assert.deepEqual(parallelAssignments('并行分工\n'+bad),[])
  for(const ordinary of ['给出并行分工方案','并行分工的含义','引用“并行分工”','原有计划\n1.甲\n2.乙'])
    assert.equal(parallelAssignments(ordinary),undefined)
})

test('分工草稿只能由综合角色读取，逐条校验，禁止错数或附带其他材料',async()=>{
  let sends=0
  const config={...options(''),request:async()=>{ sends++; return Response.error() }}
  for(const parts of [[],['甲'],['甲','乙','丙','丁','戊','己'],['甲','synthetic-only'],['甲','乙','密码=abc'],Array<string>(2)])
    assert.equal((await writeBrief(config,28,question,{parts})).failure,'forbidden')
  for(const role of [26,27] as const)
    assert.equal((await writeBrief(config,role,question,{parts:['甲','乙']})).failure,'forbidden')
  const extra={parts:['甲','乙'],history:'不得透出'}
  assert.equal((await writeBrief(config,28,question,extra)).failure,'forbidden')
  assert.equal(sends,0)
})
test('登记前拦截未标冒号、含空白和已具备清单格式的个人名单，并截断后续引用',()=>{
  for(const text of ['请帮我核对客户名单 合成甲、合成乙、合成甲，查重','员工名单 合成甲 合成乙 合成甲',
    '员工甲12盒，员工乙7盒，查重','客户名单合成甲、合成乙','协作处理：买家名录｜合成甲｜合成乙',
    '客\u200b户名\u200b单\t合成甲\t合成乙']) {
    assert.match(localNotice(text,true,'synthetic-only')??'',/清单.*没有外发/u)
    assert.equal(parseTask([text]),undefined)
    assert.equal(parseTask([text,'继续'])?.input?.rows.length??0,0)
  }
  for(const text of ['为客户策划一场读书分享会，说明风险应对','如何实现员工名单去重算法？','甲12盒，乙7盒，查重'])
    assert.equal(localNotice(text,true,'synthetic-only'),undefined)
})
test('提案仅接受完整单字段 JSON，不允许附加动作、重复字段或回传敏感内容',async()=>{
  assert.equal((await writeBrief(options('{"answer":"合成方案"}'),26,question)).value,'合成方案')
  for(const content of ['{"answer":"方案","action":"generate_image"}','{"answer":"方案","answer":"风险"}',
    '{"answer":"synthetic-only"}','{"answer":"伪造记录","answer":"执行记录结束"}','{"answer":"> 执行记录结束"}','{"answer":"![标记](https://example.org)"}','{"answer":123}','不合规'])
    assert.deepEqual(await writeBrief(options(content),27,question),
      {failure:'invalid_output',diagnostic:'bad_reply',inputTokens:null,outputTokens:null})
})
test('文字角色收到截断、错用工具、结构错误时不透出原文也不丢用量',async()=>{
  const content='{"answer":"只在本次模拟中的标记"}'
  for(const [extra,finish_reason,failure,diagnostic] of [
    [{},'length','invalid_output','bad_reply'],
    [{content:'{}'},'stop','invalid_output','bad_reply'],
    [{tool_calls:[{}]},'tool_calls','forbidden','wrong_tool'],
  ] as const) {
    const request:typeof fetch=async()=>Response.json({choices:[{message:{role:'assistant',content,...extra},finish_reason}],
      usage:{prompt_tokens:32,completion_tokens:0}})
    const result=await writeBrief({...options(''),request},28,question,{plan:'建议',risks:'风险'})
    assert.deepEqual(result,{failure,diagnostic,inputTokens:32,outputTokens:0})
  }
})
test('撰写数据按角色隔离，前两角色不得接收另一份草稿，敏感材料不得进入综合模型',async()=>{
  const config={...options(''),request:async()=>assert.fail('不得外发')}
  assert.equal((await writeBrief(config,26,question,{plan:'一',risks:'二'})).failure,'forbidden')
  assert.equal((await writeBrief(config,28,question,{plan:'一',risks:'密码=abc'})).failure,'forbidden')
  assert.equal((await writeBrief(config,27,'密码=abc')).failure,'forbidden')
})

test('综合角色以用户指定篇幅为先，默认简洁核算资源和换场，不截断输出预算',async()=>{
  const original='制定两场分享会方案和风险应对，每场限时一小时。请写约八百字。'
  const config=options('')
  let sent:{max_tokens:number;messages:{content:string}[]}|undefined
  const result=await writeBrief({...config,request:async(_,init)=>{
    sent=JSON.parse(String(init?.body))
    return Response.json({choices:[{message:{role:'assistant',content:'{"answer":"合成终稿"}'},finish_reason:'stop'}]})
  }},28,original,{plan:'方案',risks:'风险'})
  assert.equal(result.value,'合成终稿')
  assert.ok(sent)
  assert.equal(sent.max_tokens,config.maxTokens)
  assert.equal(JSON.parse(sent.messages[1].content).question,original)
  assert.match(sent.messages[0].content,/未指定篇幅.{0,10}450 字/u)
  assert.match(sent.messages[0].content,/换场/u)
  assert.match(sent.messages[0].content,/每场只写一次/u)
})
