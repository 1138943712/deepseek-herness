import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { completeChat } from '../../apps/gateway/deepseek-chat.ts'
import { allowedImages, imageAgent, imageCall } from '../../apps/gateway/image-agent.ts'
import { selection } from '../../apps/gateway/image-selection.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { plannedReference, referenceTool } from '../../apps/gateway/reference-agent.ts'
import type { Turn } from '../../apps/gateway/chat-service.ts'

const text='参考这个图裂变其他的图'
const turn:Turn={binding:{employeeId:'101',version:1},sessionKey:'s',eventKey:'e',text,refs:[],
  source:{sessionId:'s',sourceMessageId:'e',outputIndex:1},omitHistory:true,selected:'812',recoveryVersion:3,
  policy:structuredClone(defaultAgentPolicy)}
const unexpected=():never=>assert.fail('不允许其他调用')

test('参考图、会话指代、裂变和逐商品只授予本次以图生图工具，保留只读和原单图路径',()=>{
  for(const raw of [text,'【参考图 #812】'+text,'用上一张图生成三张不同场景的主图',
    '【参考图 #812】参考这张图生成白底图、场景图和卖点图','【参考图 #812】【参考图 #813】这两个商品分别生成一张场景主图',
    '【参考图 #812】【参考图 #813】将这两张参考图的商品合成一张组合图','【参考图 #812】批量生图：\n1. 雪山\n2. 海边']) {
    const {error,instruction,selected,additional}=selection(raw)
    assert.equal(error,undefined,raw)
    assert.equal(intentRoute(instruction,selected,additional?.length),'image',raw)
    assert.deepEqual(allowedImages(instruction,1,selected,additional?.length),[referenceTool],raw)
  }
  for(const question of ['我说'+text+'为什么不生效的','“'+text+'”','先别裂变这个图','先不要参考这个图裂变其他的图',
    '参考这个图裂变两张，暂不提交','参考这张图生成6张','请解释如何裂变这张图','参考这个图裂变几张','参考这个图裂变其他的图？'])
    assert.deepEqual(allowedImages(question,1,'812'),[],question)
  for(const query of ['上一张图的裂变任务进度','查看上图裂变的进度','这张图裂变失败了']) {
    assert.equal(intentRoute(query),'lookup')
    assert.equal(plannedReference({text:query}),undefined)
  }
  assert.deepEqual(allowedImages('分析这张裂变图的颜色',1,'812'),['analyze_image'])
  assert.deepEqual(allowedImages('只把背景换成白色',1,'812'),['edit_image'])
  assert.deepEqual(allowedImages('分析这张图的内容',1,'812'),['analyze_image'])
})

test('只接受一次原生生成决定，模型无权分配张数和素材，不能用文字模拟',async()=>{
  const choice={id:'ref_1',name:referenceTool}
  const names=allowedImages(text,1,'812')
  for(const args of [{},{decision:'generate',assetId:'99'},{decision:'generate',count:5},{decision:1}])
    assert.equal(imageCall([{...choice,args}],names),undefined)
  async function ask(decision:string,content:string|null=null) {
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      assert.equal(body.tools.length,1)
      assert.deepEqual(body.tool_choice,{type:'function',function:{name:referenceTool}})
      assert.deepEqual(body.tools[0].function.parameters.required,['decision'])
      assert.equal(body.messages.length,2)
      assert.ok(!JSON.stringify(body.messages).includes('812'))
      const call={id:choice.id,type:'function',function:{name:referenceTool,arguments:JSON.stringify({decision})}}
      return Response.json({choices:[{message:{role:'assistant',content,tool_calls:[call]},finish_reason:'tool_calls'}]})
    }
    return completeChat('fixture-only',text,[],[],AbortSignal.timeout(1000),request,1,
      {policy:turn.policy,messages:[],access:'list',imageTools:names,references:1})
  }
  assert.match((await ask('clarify')).answer??'',/没有提交/u)
  assert.equal((await ask('generate','已为你安排')).image,undefined)
  const {image}=await ask('generate')
  assert.deepEqual(image,choice)
  let calls=0
  const api={authorize:unexpected,handle:unexpected,candidates:unexpected,recentForChat:unexpected,
    statusForChat:unexpected,fromChat:unexpected,fromBatch:unexpected,async fromReference(...args:unknown[]) {
      calls++
      assert.deepEqual(args.slice(0,5),[turn.binding,turn.source,text,plannedReference(turn),[]])
      assert.equal(args[6],'812')
      return '已登记'
    }}
  const agent=imageAgent(api,turn,[],'')
  const signal=AbortSignal.timeout(1000)
  assert.equal(await agent.execute(image,signal,unexpected),'已登记')
  await assert.rejects(agent.execute(image,signal,unexpected))
  const stale={assetId:'998',sha256:'fixture',eventKey:'old',mode:20}
  assert.match(imageAgent(api,{...turn,selected:undefined,previousEventKey:'other'},[stale],'').preflight()??'',/没有提交/u)
  assert.equal(imageAgent(api,{...turn,selected:undefined,previousEventKey:'old'},[stale],'').preflight(),undefined)
  for(const phrase of ['参考上图裂变2张','用之前那张图裂变3张'])
    assert.ok(selection('【参考图 #812】'+phrase).error)
  const missing=imageAgent(api,{...turn,selected:undefined},[],'')
  assert.match(missing.preflight()??'',/继续编辑/u)
  assert.match(await missing.execute(image,signal,unexpected),/没有提交/u)
  for(const extra of [{resumed:true},{source:undefined},{recoveryVersion:2 as const},{policy:undefined},{taskData:'上一轮'}]) {
    const denied=imageAgent(api,{...turn,...extra},[],'')
    assert.match(denied.preflight()??'',/没有提交/u)
  }
  assert.equal(calls,1)
})
