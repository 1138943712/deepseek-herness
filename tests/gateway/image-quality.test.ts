import assert from 'node:assert/strict'
import test from 'node:test'
import { qualityVerdict } from '../../apps/gateway/image-quality.ts'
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

test('以图生图逐参考图核对外形、颜色、Logo 和关键细节，疑点按原图顺序展示',()=>{
  const matched=[10,10,10,10]
  const verdict=(comparison:unknown)=>qualityVerdict(JSON.stringify({...good,comparison}),'1:1',64,64,[],2)
  const result=verdict([matched,matched])
  assert.equal(result?.status,Quality.Passed)
  assert.match(result?.summary??'',/外形、颜色、Logo 和关键细节/u)
  assert.deepEqual(verdict([[20,30,10,10],[10,10,20,30]]),
    {status:Quality.Attention,summary:'对照参考图1，成品的外形与要求不符，颜色无法确认。对照参考图2，成品的Logo与要求不符，关键细节无法确认。请对照原图复核。'})
  assert.equal(qualityVerdict(JSON.stringify({...good,comparison:[matched],readback:['春季上新']}),'1:1',128,64,['春季上新'],1)?.status,Quality.Attention)
  assert.equal(qualityVerdict(JSON.stringify({...good,comparison:[matched],readback:['春季上新']}),'1:1',64,64,['夏日上新'],1)?.status,Quality.Attention)
})

test('以图生图拒绝模型自报通过、旧五项分数、漏图、漏项、错码及重复字段',()=>{
  const matched=[10,10,10,10]
  const base={...good,comparison:[matched]}
  const content=JSON.stringify(base)
  const verdict=(text:string)=>qualityVerdict(text,'1:1',64,64,[],1)
  for(const invalid of [json,JSON.stringify({...base,passed:true}),content.replace('"comparison":','"comparison":[],"comparison":'),
    ...[undefined,null,[],matched,[matched,matched],[[10,10,10]],[[10,10,10,'10']],[[10,10,10,40]],[[10,10,10,10,10]]]
      .map(comparison=>JSON.stringify({...base,comparison}))]) assert.equal(verdict(invalid),undefined)
  assert.equal(qualityVerdict(content,'1:1',64,64),undefined)
  assert.equal(qualityVerdict(json,'1:1',64,64,[],-1),undefined)
  assert.equal(qualityVerdict(json,'1:1',64,64,[],4),undefined)
})
