import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseImageIntent } from '../../packages/contracts/image-intent.ts'

test('明确单张文生图和指定单张参考素材保留本人原话', () => {
  for (const instruction of ['生成一张白色水杯主图', '请帮我生成一张水杯主图，用蓝色背景。', '画1张鞋子展示图，柔光']) {
    assert.deepEqual(parseImageIntent(instruction), { instruction, referenceAssetIds: [] })
  }
  for (const instruction of ['保留杯身颜色和把手形状，换个背景生成一张主图', '用这张图生成一张主图', '生成一张主图']) {
    assert.deepEqual(parseImageIntent('【参考图 #8412】 ' + instruction), { instruction, referenceAssetIds: ['8412'] })
    assert.equal(parseImageIntent(instruction), undefined)
  }
})

test('不从负面、间接、引用、含敏感信息、多义或数量不明确的语句登记生图', () => {
  const direct = '生成一张白色水杯主图'
  for (const text of [
    '以后水杯主图用浅灰背景', '整理清单并生成一张水杯主图', '这次生成水杯主图用蓝色背景',
    '帮我润色‘生成一张水杯图’这句提示词', '生成一张主图的提示词', direct + '吗？',
    direct + '，不对', '请先别' + direct, '假如' + direct, '示例 ' + direct, '模拟' + direct, '“' + direct + '”',
    '> ' + direct, '    ' + direct, '请\n' + direct, '生成一张发给客户的主图', '生成一张带账号的主图',
    direct + '再画一张鞋子主图', '生成两张水杯展示图', '生成一张水杯主图，再生成一张备用图',
    '【参考图 #0】' + direct, '【参考图 #1】【参考图 #2】' + direct, '【参考图 #15】保留杯身，别生成一张主图',
    '【参考图 #1234567890123】' + direct, '【参考图 #001】' + direct, '生成一张参考图', '生成一张产品图',
    '生成一张' + '白'.repeat(260) + '图', '生成一张水杯主图 https://example.org', '生成1张水杯主图，背景用蓝色？',
  ]) assert.equal(parseImageIntent(text), undefined, text)
})
