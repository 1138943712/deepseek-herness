import assert from 'node:assert/strict'
import test from 'node:test'
import { selection,originalRatio } from '../../apps/gateway/image-selection.ts'
import { allowedImages } from '../../apps/gateway/image-agent.ts'

test('附件和比例按顺序解出，指代当前参考，不把第二张误当两张成品',()=>{
  const result=selection('【参考图 #3】【参考图 #1】【比例 16:9】把第一张图和第二张图合成一张画')
  assert.deepEqual(result,{instruction:'把图一和图二合成一张画',selected:'3',additional:['1'],aspectRatio:'16:9'})
  assert.ok(allowedImages(result.instruction,1,result.selected).includes('edit_image'))
  assert.equal(selection('画一张 3：4 海报').aspectRatio,'3:4')
  assert.equal(originalRatio(1024,768),'4:3')
  assert.equal(originalRatio(640,601),'1:1')
  assert.equal(selection('下午 12:05 开会').error,undefined)
})
test('参考冲突、重复、超量、无效画幅和多成品不发单',()=>{
  for(const s of ['【参考图 #1】【参考图 #1】换背景','【参考图 #1】【参考图 #2】【参考图 #3】【参考图 #4】改图',
    '【参考图 #1】【参考图 #2】改第三张','【比例 5:7】改图','【比例 3:4】画一张 4:3 海报','【参考图 #1】','请画画【比例 4:3】'])
    assert.ok(selection(s).error,s)
  const multi=selection('【参考图 #1】【参考图 #2】生成两张海报')
  assert.ok(!allowedImages(multi.instruction,1,multi.selected).includes('edit_image'))
})
