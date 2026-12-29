import assert from 'node:assert/strict'
import test from 'node:test'
import { imageQueries } from '../../apps/gateway/chat-tools.ts'
import { completeChat } from '../../apps/gateway/deepseek-chat.ts'
import { allowedImages, imageAgent } from '../../apps/gateway/image-agent.ts'
import type { Turn } from '../../apps/gateway/chat-service.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { imageDecision } from '../../apps/gateway/image-intent.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'

async function propose(text:string,tool:string,policy=structuredClone(defaultAgentPolicy),follow=false) {
  let names:string[]=[]
  const request:typeof fetch=async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    names=body.tools?.map((item:{function:{name:string}})=>item.function.name)??[]
    const tool_calls=[{id:'call_1',type:'function',function:{name:tool,arguments:'{}'}}]
    return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls},finish_reason:'tool_calls'}]})
  }
  const reply=await completeChat('fixture-only',text,[],[],AbortSignal.timeout(1000),request,2,
    {policy,messages:[],follow,access:'list',imageTools:allowedImages(text,2)})
  return {reply,names}
}

test('第三期只读策略不会误删单轮原生图片工具，模型只能选择本轮提供的动作',async()=>{
  for(const [text,tool] of [['来个霓虹雨夜里的纸飞机','generate_image'],['再浅一点','edit_image'],
    ['把背景换成淡粉色','edit_image'],['识别上一张图里的主体和颜色','analyze_image']]) {
    const {reply,names}=await propose(text,tool)
    assert.equal(intentRoute(text),'image',text)
    assert.ok(names.includes(tool),text)
    assert.equal(names.includes('list_recent_images'),false)
    assert.deepEqual(reply.image,{id:'call_1',name:tool})
  }
})

test('明确的文字任务及普通咨询不授予图片权限，模型自行请求也不认可',async()=>{
  for(const text of ['甲10盒，乙两盒，合计','保留第一条','列出重复项','来个笑话','来个简单的例子',
    '如何给图片换背景','海报设计有什么建议','可以画一幅猫吗','帮我写一份海报设计方案','别把背景换成白色',
    '不要改图','图像生成一般要等多久','请解释“画一只猫”的意思','下次画一只猫','我平时喜欢什么背景',
    '画图有什么好处','讨教一下生成图片的原理','分析图片生成过程','海报出错了','做一张流程图','来个简单的算法',
    '给我生成一张统计表','来个明天的计划','这张图的质检通过了吗','这张图的文字怎么改','先不要帮我分析这张图',
    '帮我做张表','制作一张周报','做一张课程表','不要读历史。识别上一张图的颜色','请勿读取原图']) {
    const {reply,names}=await propose(text,'generate_image')
    assert.deepEqual(allowedImages(text,2),[],text)
    assert.equal(names.includes('generate_image'),false,text)
    assert.equal(reply.image,undefined,text)
  }
})

test('识图只给观察权限，没有原图、否定读取、无关问候时不得降为生成',()=>{
  for(const text of ['看一下上张图有没有水印','这张图里是什么颜色的形状？','识别图片','分析图里的构图','请描述上一张图']) {
    assert.deepEqual(allowedImages(text,1),['analyze_image'],text)
    assert.deepEqual(allowedImages(text,0),[],text)
  }
  for(const text of ['您好','别看图','不要分析这张图','不要生图','分析其他会话里的图片','以后都画猫'])
    assert.deepEqual(allowedImages(text,1,'79'),[],text)
})

test('新建与修正只允许相应操作，工具执行前还能用本人相同原话核验',()=>{
  for(const text of ['给我画一张星空','再给我画一张与上图无关的小猫','再给我画一张与上张图无关的星空',
    '帮我做张咖啡海报','帮我做张霓虹雨夜里的纸飞机','给我生成一张海报，背景换成橙色',
    '请创作一张极简插画，纯白背景中央只有一个纯蓝色圆形，无文字无阴影',
    '画一张 4:3 海报，写上「今晚 20:00 开抢」','画一只小猫，不要文字，不要水印']) {
    assert.equal(intentRoute(text),'image',text)
    assert.deepEqual(allowedImages(text,2),['generate_image'],text)
    assert.ok(imageDecision({action:'create',description:text},text),text)
  }
  for(const text of ['把第一张背景换成海边','给第一版加个帽子','帮我改成黑色','再自然一点','画面里加一只猫',
    '把上一张背景换成白色，其他不要改','换成水彩风格','请把刚才的图调亮一点']) {
    assert.equal(intentRoute(text),'image',text)
    assert.deepEqual(allowedImages(text,2),['edit_image'],text)
    assert.ok(imageDecision({action:'edit',description:text},text),text)
  }
})

test('原生图片工具不混入查单、追问或禁用的只读步骤',async()=>{
  for(const text of ['查看上一张图的质检结果','上一张图生成好了没有','另一张呢？','它的进度呢']) {
    assert.equal(intentRoute(text),'lookup',text)
    const {reply,names}=await propose(text,'generate_image')
    assert.deepEqual(names,['list_recent_images'])
    assert.equal(reply.image,undefined)
  }
  const policy=structuredClone(defaultAgentPolicy)
  policy.tools.list_recent_images=false
  const denied=await propose('查看上一张图的质检结果','list_recent_images',policy)
  assert.deepEqual(denied.names,[])
  assert.equal(denied.reply.tools,undefined)
  assert.deepEqual((await propose('再浅一点','edit_image',policy,true)).names,[])
  assert.equal((await propose('再浅一点','edit_image',policy)).reply.image?.name,'edit_image')
  policy.maxSteps=1
  const exhausted=await propose('再浅一点','edit_image',policy)
  assert.deepEqual(exhausted.names,[])
  assert.equal(exhausted.reply.image,undefined)
})

test('单轮图片工具不能重复执行或从恢复任务、缺失来源的消息发单',async()=>{
  let submitted=0
  const unexpected=():never=>assert.fail('不应执行其他动作')
  const api={fromBatch:unexpected,fromReference:unexpected,authorize:unexpected,handle:unexpected,candidates:unexpected,recentForChat:unexpected,statusForChat:unexpected,
    async fromChat(){submitted++;return '已登记'}}
  const turn:Turn={binding:{employeeId:'101',version:1},sessionKey:'s',eventKey:'e',text:'画一只猫',refs:[],
    source:{sessionId:'s',sourceMessageId:'e',outputIndex:1},omitHistory:false}
  const call={id:'first',name:'generate_image'} as const
  const signal=AbortSignal.timeout(1000)
  const active=imageAgent(api,turn,[],'')
  assert.equal(await active.execute(call,signal,unexpected),'已登记')
  await assert.rejects(active.execute({...call,id:'another'},signal,unexpected),/图片工具不可用/u)
  const lease={owner:'test',marker:'test',revision:'test',step:1,remaining:1000,progress:[]}
  for(const blocked of [{...turn,lease},{...turn,resumed:true},{...turn,source:undefined}]) {
    const agent=imageAgent(api,blocked,[],'')
    assert.deepEqual(agent.names,[])
    await assert.rejects(agent.execute(call,signal,unexpected),/图片工具不可用/u)
  }
  assert.equal(submitted,1)
})

test('清单、算术、普通比较和闲聊不会被图片指代抢走',()=>{
  for(const text of ['甲10盒、乙3盒，按数量降序','再加甲2盒','把甲改成三张','筛选大于10盒','合计多少盒',
    '帮我把这两笔整理一下','请计算 2+3','继续','生成一张表格','保留第一条'])
    assert.equal(intentRoute(text),'task',text)
  for(const text of ['比较一下苹果和安卓的区别','你是谁','今天周几','查询别人的偏好','请帮我写一份年度总结'])
    assert.equal(intentRoute(text),'chat',text)
})

test('明确要求与前图无关的新作不依赖“再”字，也不能编辑已选素材',()=>{
  for(const text of ['生成一张与上一张无关的插画','另画一张夜景，和上图无关','请帮我绘制一幅与原图无关的星空']) {
    assert.deepEqual(allowedImages(text,2),['generate_image'],text)
    assert.deepEqual(allowedImages(text,2,'79'),[],text)
    assert.equal(imageDecision({action:'edit',description:text},text),undefined)
  }
  for(const text of ['用上一张图生成一张主图','用上一张图生成一张星空插画'])
    assert.deepEqual(allowedImages(text,1),['generate_from_reference'])
  assert.deepEqual(allowedImages('请解释生成一张与上一张无关的插画是什么意思',1),[])
})

test('禁读历史时查询执行器也不能接受模型提出的查图调用',async()=>{
  const text='不要读历史。查一下上一张图生成好了吗'
  assert.equal(intentRoute(text),'chat')
  let reads=0
  const query=imageQueries({async recentForChat(){reads++;return []},async statusForChat(){throw Error()}},
    {employeeId:'101',version:1},'session',text)
  assert.deepEqual(query.access(),[])
  await assert.rejects(query.run(null,{content:null,calls:[{id:'call_1',name:'list_recent_images'}]},AbortSignal.timeout(1000)))
  assert.equal(reads,0)
})
