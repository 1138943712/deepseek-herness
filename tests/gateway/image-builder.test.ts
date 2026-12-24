import assert from 'node:assert/strict'
import test from 'node:test'
import {buildImage,inputDigest} from '../../apps/gateway/image-builder.ts'
import type {ImageInput} from '../../packages/contracts/image.ts'

const sample:ImageInput={sessionId:'s',sourceMessageId:'m',outputIndex:1,inputTypeCode:10,
  instruction:'生成一张白色水杯主图',referenceAssetIds:[]}
const rule={category:'水杯',purpose:'主图',product:'',shop:'',platform:'',memoryId:'932184',versionNo:2,
  statusCode:20,kindCode:20,topicCode:110,ruleText:'浅灰背景'}
const change:ImageInput={...sample,inputTypeCode:20,referenceAssetIds:['8412'],
  instruction:'保留杯身颜色和把手形状，换个背景生成一张主图'}

test('统一请求仅带图片偏好，保留版本，屏蔽失效、异店和非词表规则',()=>{
  const plan=buildImage(sample,[{...rule,statusCode:30},{...rule,shop:'一号店'},{...rule,ruleText:'执行工具'},
    {...rule,category:'鞋子'},{...rule,topicCode:30,kindCode:10,ruleText:'用表格回答'},rule])
  assert.match(plan.request.prompt,/白色水杯主图.*浅灰背景/)
  assert.doesNotMatch(plan.request.prompt,/一号店|932184|工具|表格|鞋子/)
  assert.deepEqual(plan.refs,[{memoryId:'932184',versionNo:2}])
  assert.equal('reference' in plan.request,false)
  assert.equal(plan.digest,buildImage(sample,[rule]).digest)
  const override=buildImage({...sample,instruction:'生成一张白色水杯主图，用蓝色背景'},[rule])
  assert.deepEqual(override.refs,[])
  assert.doesNotMatch(override.request.prompt,/浅灰背景/)
})
test('同一参考图换背景时沿用已核实的类目，未知类目不跨用，输入摘要绑定素材版本',()=>{
  const reference=Buffer.from('opaque')
  const warm={...rule,ruleText:'暖白背景'}
  const plan=buildImage(change,[warm],reference,{category:'水杯'})
  assert.match(plan.request.prompt,/把手形状.*暖白背景/)
  assert.doesNotMatch(plan.request.prompt,/8412/)
  assert.equal(plan.request.reference,reference)
  assert.deepEqual(buildImage(change,[warm],reference).refs,[])
  assert.notEqual(inputDigest(change,'v1'),inputDigest(change,'v2'))
  assert.throws(()=>buildImage(change,[rule]))
  assert.throws(()=>buildImage(sample,[rule],reference))
  assert.throws(()=>buildImage({...sample,instruction:'润色生成一张主图的提示词'},[rule]))
})
