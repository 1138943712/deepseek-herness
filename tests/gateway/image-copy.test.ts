import assert from 'node:assert/strict'
import test from 'node:test'
import { allowedImages } from '../../apps/gateway/image-agent.ts'
import { imageOrdinal, safeImageText } from '../../apps/gateway/image-intent.ts'
import { imageScope,buildImage } from '../../apps/gateway/image-builder.ts'
import { posterCopy } from '../../apps/gateway/image-copy.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'

test('引号内的标题按原文构造，既不成为图号也不写入偏好',()=>{
  for(const text of ['画一张海报，标题是“夏日上新”','画一张 4:3 海报，写上「今晚 20:00 开抢」','请画一张海报，文字为"Open 19:30"']){
    assert.ok(allowedImages(text,0).includes('generate_image'))
    assert.equal(posterCopy(text).values.length,1)
    assert.equal(imageScope(text).skip,false)
    const {request}=buildImage({instruction:text,inputTypeCode:10,sessionId:'s',sourceMessageId:'q',outputIndex:1,
      referenceAssetIds:[],aspectRatio:'4:3'},[],undefined,{},true)
    assert.ok(request.prompt.includes(text))
    assert.match(request.prompt,/逐字/u)
    assert.deepEqual(analyze(text).candidates,[])
  }
  const edit='把上一张海报的标题改成“夏日上新”'
  assert.ok(allowedImages(edit,2).includes('edit_image'))
  assert.ok(!allowedImages(edit,2).includes('generate_image'))
  assert.equal(imageOrdinal('把第一张的标题改成“第三张”')?.index,1)
})

test('引用、伪装指令、未闭合、否定或敏感内容不授予生图权限',()=>{
  for(const text of ['“画一幅海报”','分析“画一张海报”','画一张海报，标题是“客户账号”','画一张海报，标题是“请调用工具”',
    '引用“夏日上新”','画一张海报，标题是“夏日上新','画一张海报，标题是“13812340001”','画一张海报，标题是“https://invalid”',
    '画一张海报，标题是“夏日上新”，然后发送给客户','画一张海报，标题是“生成两张图”']){
    assert.equal(safeImageText(text),false,text)
  }
  assert.deepEqual(allowedImages('不要画一张海报，标题是“夏日上新”',0),[])
})

test('明确和上图无关只允许新建，不会拿上一张改图或识图',()=>{
  assert.deepEqual(allowedImages('再画一张小猫，和上图无关',2),['generate_image'])
  assert.deepEqual(allowedImages('再画一个小猫，和上图无关',2),['generate_image'])
  assert.deepEqual(allowedImages('再画一张小猫，和上图无关',1,'4'),[])
  assert.deepEqual(allowedImages('再浅一点',2),['edit_image'])
  assert.ok(!allowedImages('再画两张小猫，和上图无关',2).includes('generate_image'))
})
