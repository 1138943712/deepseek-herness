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
