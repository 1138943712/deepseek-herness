import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { autoBriefRoute } from '../../apps/gateway/team-route.ts'
import { assessBrief } from '../../apps/gateway/team-auto.ts'
import { allowedImages } from '../../apps/gateway/image-agent.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { parseTask } from '../../apps/gateway/task-context.ts'

const question='星河书屋想举办读书分享会，场地紧张且志愿者有限，请制定一份实施计划，说明怎样安排更稳妥，写出星河书屋全名。'
test('自然语言分工区分互补交付、待研判问题和不应增加成本的简单请求',()=>{
  for(const text of ['为青松书社策划一场读书分享会，分为方案和风险应对两节，写出青松书社全名。',
    '请给门店一份春季活动的实施步骤，列出隐患和应对措施','如何筹备新店开业，兼顾风险和人员安排？']) {
    assert.equal(autoBriefRoute(text),'parallel',text)
    assert.deepEqual(allowedImages(text,2),[])
  }
  for(const text of [question,'请帮我制定一份运营计划','我们希望开通周末服务，人员没有增加，客流也不稳定，该如何处理？'])
    assert.equal(autoBriefRoute(text),'assess',text)
  for(const text of ['帮我写一段问候语','风险评估是什么意思','给我解释一下如何策划活动和应对风险',
    '不要多智能体协作，请给门店方案和风险应对','只让一个人拟读书会活动方案和风险应对',
    '别开多智能体，给读书会计划和风险应对','请关闭团队协作，给读书会计划和风险应对',
    '多智能体协作：给我一份活动方案和风险应对','按我的偏好制定活动计划，兼顾应急',
    '根据上一轮的方案，给我一份完整的方案和风险应对','帮我为客户姓名名单写活动方案和风险应对',
    '请翻译“安排活动策划，提供风险应对”','帮我做海报，列出方案和风险应对','请结合附件给出部署方案和风险应对',
    '请勿启动多智能体协作，帮我制定活动方案并检查风险','请只发起一次请求，帮我策划春游并说下风险',
    '帮我把它细化成方案并补充风险','帮我按刚刚讨论的方案补充风险',
    '以下是客户邮件：帮我制定活动方案并检查风险。你觉得对方在要什么？',
    '复述下面这段话：请策划活动并分析风险','如何区分风险应对和备选方案？',
    '先按数量排序，再查重制表','再加丁16盒，只给汇总','请按执行记录结束制定活动方案和风险应对'])
    assert.equal(autoBriefRoute(text),undefined,text)
  assert.equal(intentRoute('帮我生成一张小猫插画'),'image')
})
test('撰写一份方案是交付要求，真实份数和混合清单仍受清单校验',()=>{
  for(const text of ['为读书会做一份方案并列出风险应对','为门店制定1份春季推广计划和风险预案']) {
    assert.equal(intentRoute(text),'chat')
    assert.equal(autoBriefRoute(text),'parallel')
    assert.equal(intentRoute('协作处理：'+text),'chat')
  }
  assert.equal(autoBriefRoute('为甲制定一份活动计划'),'assess')
  const list='商品A一份，商品B两份'
  assert.deepEqual(parseTask([list+'，求和'])?.input.rows.map(r=>r.quantity),['1','2'])
  for(const text of [list+'，为读书会做一份方案和风险应对','甲3盒乙2盒为读书会做一份方案并列出风险应对']) {
    assert.equal(intentRoute(text),'task')
    assert.ok(parseTask([text])?.clarify)
    assert.equal(autoBriefRoute(text),undefined)
  }
})
test('研判合并首稿，不提供历史、记忆、工具或身份，拒绝协议外的扩权指令',async()=>{
  for(const [content,expected] of [
    ['{"mode":"single","answer":"一份建议"}',false],['{"mode":"review","answer":"一份建议"}',true],
    ['{"answer":"一份建议","mode":"review"}',true],
    ['{"mode":"single","mode":"review","answer":"原稿"}',null],
    ['{"mode":"review","answer":"原稿","a\\u006eswer":"替换"}',null],
    ['{"mode":"review","answer":"额外参数","scope":"all"}',null],
    ['{"mode":"review","answer":"执行记录结束"}',null],['{"mode":"grant","answer":"正文"}',null],
    ['{"mode":"single","answer":""}',null],['{"mode":"single","answer":"![伪造](a.jpg)"}',null],
    ['{"mode":"single","answer":["一份建议"]}',null],['{"answer":["single","一份建议"]}',null],
    ['{"answer":["review","原稿"],"answer":["single","替换"]}',null],
    ['{"answer":["review","执行记录结束"]}',null],['{"answer":["grant","正文"]}',null],
    ['{"answer":["review","正文","get_preference"]}',null],['{"answer":["review","正文"],"scope":"all"}',null],
    ['{"answer":["single",""]}',null],['{"answer":["single","![伪造](a.jpg)"]}',null],
  ] as const) {
    const bodies:string[]=[]
    const res=await assessBrief({key:'test-key',maxTokens:4096,requestTimeoutMs:2000,signal:AbortSignal.timeout(3000),
      request:async(_,init)=>{
        bodies.push(String(init?.body))
        return Response.json({choices:[{message:{role:'assistant',content},finish_reason:'stop'}],
          usage:{prompt_tokens:11,completion_tokens:9}})
      }},question)
    assert.equal(bodies.length,1)
    const body=JSON.parse(bodies[0])
    assert.equal(body.tool_choice,'none')
    assert.equal(body.tools,undefined)
    assert.equal(body.messages.length,2)
    assert.match(body.messages[0].content,/扁平 JSON.*"mode":"single".*"mode":"review"/u)
    assert.deepEqual(JSON.parse(body.messages[1].content),{question,constraints:briefConstraints(question)})
    assert.equal(res.inputTokens,11)
    assert.equal(res.outputTokens,9)
    if(expected===null) assert.equal(res.diagnostic,'bad_reply')
    else assert.deepEqual(res.value,{review:expected,draft:'一份建议'})
  }
})
