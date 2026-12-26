import assert from 'node:assert/strict'
import test from 'node:test'
import { followReference, needsImageDetails, parseImageIntent, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { imageDecision, routedInput, selectImage } from '../../apps/gateway/image-intent.ts'
import { permitted } from '../../apps/gateway/image-policy.ts'
import { imageTurn } from '../../plugins/harness/image.ts'
import { buildImage } from '../../apps/gateway/image-builder.ts'
import type { ImageInput } from '../../packages/contracts/image.ts'

function noSubmission(text:string) {
  assert.equal(parseImageIntent(text),undefined,text)
  assert.equal(needsImageDetails(text),false,text)
  assert.equal(imageTurn({id:'s',header:{}},{content:[{type:'text',text}]},
    {eventId:'m',text},Promise.resolve(true)),undefined,text)
  const policy = {mode:20 as const,selfService:true,key:'synthetic'}
  for (const [action,inputTypeCode] of [['create',10],['edit',20]] as const) {
    assert.equal(imageDecision({action,description:text},text),undefined,text)
    const input:ImageInput = {sessionId:'s',sourceMessageId:'m',outputIndex:1,inputTypeCode,
      instruction:text,referenceAssetIds:inputTypeCode===20 ? ['123'] : []}
    assert.ok(!routedInput(input),text)
    for (const routed of [false,true]) {
      assert.equal(permitted('101',input,inputTypeCode===20?'b'.repeat(64):null,policy,routed),false,text)
      if (action === 'create') assert.throws(()=>buildImage(input,[],undefined,{},routed),text)
    }
  }
}

test('省略对象的紧邻追问一律不转为生图，显式改图不被追问规则截获',()=>{
  for (const text of ['它现在好了吗','它的进度呢','那它的失败原因是什么？','这张图目前怎么样了','它现在的进度']) {
    assert.equal(followReference(text),'current',text)
    noSubmission(text)
  }
  for (const text of ['另一张的失败原因呢','那另外一张图的详情','另一张的状态如何','那另一张呢？']) {
    assert.equal(followReference(text),'other',text)
    noSubmission(text)
  }
  for (const text of ['那张图改亮一点','另一张构图如何','那它的进度条改成紫色']) {
    assert.equal(followReference(text),undefined)
  }
})

test('仅有一份成品也不能把排除本图、指定其他会话或更早的修改请求绑定到它',()=>{
  const current={assetId:'16',sha256:'d'.repeat(64),mode:20}
  const older={...current,assetId:'11'}
  for(const text of [
    '我不要上一张，改之前那张','把前一个会话里的那张图换成海边','把另一个聊天中的头像改成黑白',
    '用倒数第二张做底图','别用这张，改另一张','用前一张重新配色','把上上张图调亮','只改第2张',
    '用其他会话的成品做主图','取上个对话的图加朵花',
  ]) {
    for(const candidates of [[current],[current,older]]) {
      assert.equal(typeof selectImage(text,candidates),'string',text)
    }
    assert.equal(imageDecision({action:'create',description:text},text),undefined,text)
  }
  for (const text of ['沿用最新一张加只猫','在最后一张上加一朵花','沿用刚才那张']) {
    assert.equal(imageDecision({action:'create',description:text},text),undefined,text)
    assert.equal(selectImage(text,[current,older]),current)
  }
  assert.equal(selectImage('把上一张换成海边，不要水印',[current]),current)
  assert.equal(selectImage('改成蓝色背景',[current]),current)
})

test('已有任务的去向、进度、耗时和结果问句只能查询，不能取得生图许可',()=>{
  for (const text of [
    '生图到哪了','生成的水杯图在哪里','生成的海报在哪儿看','生成一张水杯图完成了没有',
    '生成一张水杯图成功了没','生成一张水杯图啥时候能好','画好了没','出图太慢了','出图要等几分钟',
    '生成一张水杯图失败了','生成一张水杯图卡住了','图片还在排队吗','我这个生成任务已经失败了吗',
    '刚才那张图片还要多久','刚才任务进度怎么样','图怎么还没好','我的图好了没有',
    '刚刚这张图片有没有存好','帮我查下上次的生图记录','出图还要等多久','画的猫图在哪呢',
  ]) {
    noSubmission(text)
    assert.ok(requiresImageEvidence(text,true),text)
  }
})

test('不同出图动词搭配状态追问、不同否定词搭配绘图动作，始终禁止提交',()=>{
  for (const subject of ['生图','出图','画图','生成的海报','生成的商品主图','生成一张杯子图',
    '绘制一幅风景画','上一张图','这张图片','上一次的生图任务']) {
    for (const suffix of ['到哪里了','要等多久','完成了吗','快好了没','排队中','已经生成了没','在哪里看',
      '还需要多长时间','现在啥情况','还在排队吗','成功了没有','为什么失败','为啥没成功','是否已经完成',
      '什么时候能拿到','一直没出','还要多长时间','多久完成','怎么还没出来','的任务进度','的状态','有没有出来',
      '还有多久','已经结束了吗','已完成了么','卡住了','失败原因','到哪一步了','生成好没','到底能不能成功']) {
      const text = subject+suffix
      noSubmission(text)
      assert.ok(requiresImageEvidence(text,true),text)
    }
  }
  for (const negative of ['请不要','先不要','请勿','先别','不需要','无需','不准','不可以','无须','别',
    '禁止','不用','不要再','不要重新','别再','不要帮我','本次不要','只看不','这次不','不用再帮我']) {
    for (const action of ['出图','生图','画一只橘猫','生成一张猫图','画图','重画','改图','画',
      '帮我生成白底图','设计头像','制作海报','生成图片']) noSubmission(negative+action)
  }
})

test('对画面反馈和明确拒绝出图同时拦截快捷指令、模型误判及发送前检查',()=>{
  for (const text of [
    '画面太暗了','画质好差','画风很好','画面有错字','请勿重新生图','今天只聊，不生图','不画了',
    '只能出文字，不要图片','请不要设计头像','不要帮我做海报，先聊方案','只查不画','不 用 重 新 画',
    '现在只要文字','do not generate a new image',"don't draw a picture", 'no images please',
    '画布太小了','这张图的构图和配色怎么样？','地图加载失败怎么解决？','图片上传失败是什么原因',
  ]) {
    noSubmission(text)
    assert.ok(!requiresImageEvidence(text,true),text)
  }
  for (const description of ['猫','猫咪海报']) {
    assert.equal(imageDecision({action:'create',description},'请勿生成猫咪海报'),undefined)
  }
})

test('生成和修改成品里的状态文字、进度条或去除水印仍允许交给模型判断',()=>{
  for (const [action,text] of [
    ['create','我想要一张项目进度海报'],['create','画一张展示设备状态的海报'],
    ['create','生成一张带进度条的水杯海报'],['create','画一只小猫，不要文字，不要水印'],
    ['edit','把上一张图片改成展示设备状态的海报'],['edit','把最新这张图里的状态改为已完成'],
    ['edit','画面里加一只猫'],['edit','把画面调亮一点'],
  ] as const) {
    assert.equal(requiresImageEvidence(text,true),false,text)
    assert.deepEqual(imageDecision({action,description:text},text),{action,description:text},text)
  }
})
