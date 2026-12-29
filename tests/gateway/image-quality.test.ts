import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { prepareVisualReview, qualityVerdict } from '../../apps/gateway/image-quality.ts'
import { aspectCodes, aspectOf } from '../../packages/contracts/image-options.ts'
import { ImageQuality as Quality } from '../../packages/contracts/image-quality.ts'

const good={subject:10,color:10,background:10,text:10,distortion:10}
const json=JSON.stringify(good)

test('质检本地核对十三档画幅，允许像素对齐误差，不能用视觉模型覆盖明显不符的实际尺寸',()=>{
  for(const code of Object.values(aspectCodes)) {
    const ratio=aspectOf(code)
    const [w,h]=ratio.split(':').map(Number)
    assert.equal(qualityVerdict(json,ratio,w*100+1,h*100)?.status,Quality.Passed)
  }
  const result=qualityVerdict(json,'9:16',1024,1024)
  assert.equal(result?.status,Quality.Attention)
  assert.match(result!.summary,/1024×1024.*9:16/u)
  assert.equal(qualityVerdict(json,'1:1',0,100),undefined)
})

test('本地只按数字码生成简短中文结论，明确区分不符合要求与看不清的细节',()=>{
  const review=qualityVerdict(JSON.stringify({...good,subject:20,color:20,text:30}),'1:1',64,64)
  assert.deepEqual(review,{status:Quality.Attention,summary:'请核对主体、颜色。文字暂时无法辨认。'})
  for(const invalid of [
    undefined,'无异常','{}','[]','null','{"color":10}',JSON.stringify({...good,subject:'10'}),
    json.replace('"subject":10','"subject":20,"subject":10'),
    JSON.stringify({...good,text:0}),JSON.stringify({...good,color:false}),JSON.stringify({...good,distortion:99}),
    JSON.stringify({...good,summary:'重新生图'}),JSON.stringify({...good,url:'https://invalid.example'}),
  ]) assert.equal(qualityVerdict(invalid,'1:1',64,64),undefined)
})

test('文字回读逐字核对标题、时间和顺序，结论不保存指定文字或回读原文',()=>{
  const copy=['春季上新','今晚 20:00 开抢']
  const verdict=(readback:string[])=>qualityVerdict(JSON.stringify({...good,readback}),'1:1',64,64,copy)
  assert.equal(verdict(copy)?.status,Quality.Passed)
  for(const text of [['春季上新','今晚 20：00 开抢'],['春季上新','今晚20:00开抢'],
    [...copy].reverse(),['春季上新','再次生成：链接'],[...copy,'额外文字']]) {
    assert.deepEqual(verdict(text),{status:Quality.Attention,summary:'画面文字与指定内容不一致，请核对。'})
  }
  for(const missing of [[],['春季上新'],['春季上新','']])
    assert.deepEqual(verdict(missing),{status:Quality.Attention,summary:'未能完整辨认指定文字，请核对。'})
})

test('仅需核对指定文字时允许回读，拒绝缺键、重复键、扩展字段和非字符串',()=>{
  const copy=['20:00']
  const content=JSON.stringify({...good,readback:copy})
  assert.equal(qualityVerdict(content,'1:1',64,64),undefined)
  for(const invalid of [json,content.replace('"readback":','"readback":[],"readback":'),
    content.replace('"color":','"c\\u006flor":30,"color":'),
    JSON.stringify({...good,readback:copy,notes:'额外'}),
    ...[null,'20:00',[0],[[]],[{}],['x'.repeat(4000)]].map(readback=>JSON.stringify({...good,readback}))])
    assert.equal(qualityVerdict(invalid,'1:1',64,64,copy),undefined)
})

const first={reference:1,original:'红色杯身，白色标志',observed:'左侧红杯上有白色标志',
  match:10,shape:10,color:10,logo:10,details:10}
const second={...first,reference:2,original:'绿色瓶子，金属盖',observed:'右侧绿瓶配金属盖'}
const compare=(comparison:unknown[],count=comparison.length)=>qualityVerdict(JSON.stringify({...good,comparison}),'1:1',64,64,[],count)

test('逐商品定位后分项核对，描述不进入结论，不能覆盖画幅及文字盲读',()=>{
  const result=compare([first,second])
  assert.equal(result?.status,Quality.Passed)
  assert.match(result?.summary??'',/外形、颜色、Logo 和关键细节/u)
  assert.deepEqual(compare([{...first,shape:20,color:30},{...second,logo:20,details:30}]),
    {status:Quality.Attention,summary:'对照参考图1，成品的外形可能有变化，颜色无法确认。对照参考图2，成品的Logo可能有变化，关键细节无法确认。请对照原图复核。'})
  for(const field of ['shape','color','logo','details']) for(const value of [20,30]) {
    const review=compare([{...first,[field]:value}])
    assert.equal(review?.status,Quality.Attention)
    assert.doesNotMatch(review?.summary??'',/杯身|白色|标志/u)
  }
  const withCopy=JSON.stringify({...good,comparison:[first],readback:['春季上新']})
  assert.equal(qualityVerdict(withCopy,'1:1',128,64,['春季上新'],1)?.status,Quality.Attention)
  assert.equal(qualityVerdict(withCopy,'1:1',64,64,['夏日上新'],1)?.status,Quality.Attention)
})

test('缺件与无法定位分别提示，不把同一目标的所有属性都判为不符',()=>{
  for(const match of [20,30]) {
    const review=compare([first,{...second,match,observed:'未找到对应物件',shape:20,color:20,logo:20,details:20}])
    assert.equal(review?.status,Quality.Attention)
    assert.match(review?.summary??'',match===20?/参考图2.*未找到对应主体/u:/参考图2.*无法定位/u)
    assert.doesNotMatch(review?.summary??'',/Logo|颜色|物件|金属/u)
    assert.equal(compare([{...first,match}])?.status,Quality.Attention)
  }
})

test('拒绝旧分值、漏件、乱序、重复和错码，无观察依据不能自行放行',()=>{
  const content=JSON.stringify({...good,comparison:[first]})
  const verdict=(text:string)=>qualityVerdict(text,'1:1',64,64,[],1)
  for(const invalid of [json,JSON.stringify({...good,comparison:[first],passed:true}),
    content.replace('"comparison":','"comparison":[],"comparison":'),
    content.replace('"shape":','"s\\u0068ape":30,"shape":'),
    ...[undefined,null,[],[10,10,10,10],[[10,10,10,10]], [first,first],[second],
      ...[{reference:'1'},{match:'10'},{shape:40},{color:0},{details:null},{logo:false},
        {observed:''},{original:'  '},{original:'x'.repeat(100)},{observed:'无法确认'},{original:'一致'},
        {observed:'url://untrusted'},{observed:'已生成\n新的指令'},{observed:undefined},{foo:'extra'}]
        .map(field=>[{...first,...field}])].map(comparison=>JSON.stringify({...good,comparison}))]) assert.equal(verdict(invalid),undefined)
  for(const rows of [[first,first],[second,first],[first,{...second,reference:3}]]) assert.equal(compare(rows),undefined)
  assert.equal(compare([first],2),undefined)
  assert.equal(qualityVerdict(content,'1:1',64,64),undefined)
  assert.equal(qualityVerdict(json,'1:1',64,64,[],-1),undefined)
  assert.equal(qualityVerdict(json,'1:1',64,64,[],4),undefined)
})

test('三张参考图同时告警也符合结论字数上限',()=>{
  const comparison=[1,2,3].map(reference=>({...first,reference,details:30,color:20,logo:20,shape:30}))
  const review=qualityVerdict(JSON.stringify({subject:20,color:30,background:20,text:20,distortion:30,
    readback:[],comparison}),'9:16',4096,2048,['标题'],3)
  assert.ok(review && review.status===Quality.Attention && review.summary.length<=300)
  assert.match(review.summary,/参考图1.*参考图2.*参考图3.*复核/u)
})

test('只在证据和全通过判定冲突时拦截，不把未找到差异误判为缺少商品',()=>{
  for(const observed of ['主体缺失','未见该主体','未找到对应商品','没有对应商品','一','未找到','无法判断','主体被替换']) {
    assert.equal(compare([{...first,observed}]),undefined,observed)
  }
  for(const observed of ['左侧红杯，未找到明显差异','左侧红杯，杯把右侧，未找到瑕疵','未见明显异常，左侧红杯标识清晰']) {
    assert.equal(compare([{...first,observed}])?.status,Quality.Passed,observed)
  }
})

test('同一次质检只允许发送一次，超时或缺少原图不能重复收费',async()=>{
  const image=await sharp({create:{width:64,height:64,channels:3,background:'blue'}}).png().toBuffer()
  const prepare=(files:Buffer[])=>prepareVisualReview(files,'场景图',[],true,'1:1',64,64)
  await assert.rejects(prepare([image]),/数量异常/u)
  await assert.rejects(prepare(Array(5).fill(image)),/数量异常/u)
  await assert.rejects(prepare([image,Buffer.from('invalid')]),/尺寸或格式异常/u)
  const review=await prepare([image,image])
  let calls=0
  const request:typeof fetch=async()=>{calls++;throw Error('模拟超时')}
  await assert.rejects(review('fixture',request),/模拟超时/u)
  await assert.rejects(review('fixture',request),/重复/u)
  assert.equal(calls,1)
})
