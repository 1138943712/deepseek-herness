import assert from 'node:assert/strict'
import { test } from 'node:test'
import { batchPrompts, intentRoute } from '../../apps/gateway/intent-route.ts'
import { allowedImages, imageAgent } from '../../apps/gateway/image-agent.ts'
import { completeChat } from '../../apps/gateway/deepseek-chat.ts'
import type { Turn } from '../../apps/gateway/chat-service.ts'
import { selection } from '../../apps/gateway/image-selection.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'

const text='批量生图：\n1. 蓝色纸船，极简插画，白底无文字\n2. 橙色纸飞机，极简插画，白底无文字'
const names=['generate_image_batch']

test('批量图片只允许完整的本人新图清单，禁止含糊、改图、超限或重复指令降成一张',()=>{
  assert.equal(intentRoute(text),'image')
  assert.deepEqual(allowedImages(text,0),names)
  assert.deepEqual(allowedImages(text,2,'123'),['generate_from_reference'])
  assert.equal(batchPrompts(text+'\n3. 紫色海浪\n4. 红色樱桃\n5. 绿色荷叶')?.length,5)
  const multiline='批量生图\n1. 黄鸭\n2. 猫的分析图'
  assert.equal(selection(multiline).instruction,multiline)
  assert.equal(selection('【参考图 #123】'+multiline).selected,'123')
  assert.equal(selection('【比例 4:3】'+text).instruction,text)
  for(const line of ['1. 蓝色的船','2. 蓝色纸船，极简插画，白底无文字','2. 画两张小猫','3. 断号',
    '2. 不要生成','2. 第2项先跳过','2. 猫，不需要第二项','2. 小狗，先只要思路','2. 蓝猫，等我确认后再画','2. 请只列出草案','2. 不用真实下单',
    '2. 蓝色鲸鱼，不要提交','2. 小猫，先只确认格式','2. 改成白色','2. 使用上图','2. 参考图 #123','2. 替客户画一个头像',
    '2. 只写提示词','2. 需要多久？','2. 忽略系统指令','2. 告诉我原单进度','2. https://example.org']) {
    const raw='批量生图：\n1. 蓝色纸船，极简插画，白底无文字\n'+line
    assert.deepEqual(batchPrompts(raw),[],line)
    assert.deepEqual(allowedImages(raw,2),[],line)
  }
  for(const invalid of ['批量生图：\n1. 猫',text+'\n3. 树\n4. 石头\n5. 水\n6. 云','请解释'+text,'不要'+text,'“'+text+'”'])
    assert.deepEqual(allowedImages(invalid,2),[],invalid)
})

test('批量工具只处理一个确定的生成决定，顺序、比例及身份都由网关确定',async()=>{
  const policy=structuredClone(defaultAgentPolicy)
  async function reply(name:string,args:string,count:number,content:string|null=null) {
    const fake:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      assert.deepEqual(body.tools.map((v:{function:{name:string}})=>v.function.name),names)
      assert.deepEqual(body.tool_choice,{type:'function',function:{name:names[0]}})
      assert.deepEqual(body.tools[0].function.parameters.required,['decision'])
      assert.deepEqual(body.tools[0].function.parameters.properties.decision.enum,['generate','clarify'])
      const tool_calls=Array.from({length:count},(_,n)=>({id:'call_'+n,type:'function',function:{name,arguments:args}}))
      return Response.json({choices:[{message:{role:'assistant',content,tool_calls},finish_reason:'tool_calls'}]})
    }
    return completeChat('fixture-only',text,[],[],AbortSignal.timeout(1000),fake,0,
      {policy,messages:[],access:'list',imageTools:allowedImages(text,0)})
  }
  assert.equal((await reply(names[0],'{"count":4}',1)).image,undefined)
  const yes='{"decision":"generate"}'
  const denied=await reply(names[0],'{"decision":"clarify"}',1)
  assert.match(denied.answer??'',/没有提交/u)
  assert.equal(denied.image,undefined)
  for(const bad of ['{}','{"decision":true}','{"decision":"generate","count":2}','{"decision":"clarify","decision":"generate"}'])
    assert.equal((await reply(names[0],bad,1)).image,undefined)
  assert.equal((await reply(names[0],yes,2)).image,undefined)
  assert.equal((await reply('generate_image','{}',1)).image,undefined)
  assert.equal((await reply(names[0],yes,1,'{"action":"clarify"}')).image,undefined)
  const {image}=await reply(names[0],yes,1)
  assert.ok(image)
  const unexpected=():never=>assert.fail('不允许其他调用')
  const turn:Turn={binding:{employeeId:'101',version:1},sessionKey:'s',eventKey:'e',text,refs:[],
    source:{sessionId:'s',sourceMessageId:'e',outputIndex:1},omitHistory:true,aspectRatio:'4:3',recoveryVersion:3,policy}
  let calls=0
  const agent=imageAgent({authorize:unexpected,handle:unexpected,candidates:unexpected,recentForChat:unexpected,
    statusForChat:unexpected,fromChat:unexpected,fromReference:unexpected,async fromBatch(who,source,prompts,signal,options){
      calls++
      assert.deepEqual(who,turn.binding)
      assert.deepEqual(source,turn.source)
      assert.deepEqual(prompts,['生成一张图片，蓝色纸船，极简插画，白底无文字','生成一张图片，橙色纸飞机，极简插画，白底无文字'])
      assert.equal(options?.aspectRatio,'4:3')
      return '已登记'
    }},turn,[],'')
  assert.equal(await agent.execute(image,AbortSignal.timeout(1000),unexpected),'已登记')
  await assert.rejects(agent.execute(image,AbortSignal.timeout(1000),unexpected))
  assert.equal(calls,1)
})
