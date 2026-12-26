import assert from 'node:assert/strict'
import { test } from 'node:test'
import { needsImageDetails, parseImageIntent } from '../../packages/contracts/image-intent.ts'

test('明确单张文生图和指定单张参考素材保留本人原话', () => {
  for (const instruction of ['生成一张白色水杯主图', '请帮我生成一张水杯主图，用蓝色背景。', '画1张鞋子展示图，柔光']) {
    assert.deepEqual(parseImageIntent(instruction), { instruction, referenceAssetIds: [] })
  }
  for (const instruction of ['保留杯身颜色和把手形状，换个背景生成一张主图', '用这张图生成一张主图', '生成一张主图']) {
    assert.deepEqual(parseImageIntent('【参考图 #8412】 ' + instruction), { instruction, referenceAssetIds: ['8412'] })
    assert.equal(parseImageIntent(instruction), undefined)
  }
})

test('直接描述单个主体或明确要求绘画时，保留本轮原话并按一张文生图处理', () => {
  for (const instruction of [
    '给我生成一个兔子的图', '帮我生成一只小猫的图片', '给我生成森林的图', '生成一个小熊头像',
    '画一只橘猫', '请帮我画一张山间日出', '绘制一幅星空插画', '画一只小狗，卡通风格',
    '生成一张小兔子在草地上奔跑的图', '生成一张保温杯主图，白色背景', '给我生成一个花瓶的图。',
  ]) assert.deepEqual(parseImageIntent(instruction), { instruction, referenceAssetIds: [] })
})

test('短句、口语及多句画面描述均保持原始要求，只生成一张', () => {
  for (const instruction of [
    '生成一个橘猫', '帮我生成蓝猫', '给我生成一只小狗', '来一张海边日落的图', '帮我做一张星空插画',
    '生成一张图片：白兔在草地上跑，落日照亮树林。', '生图：一朵花在雨中绽放，清新水彩风格',
    '生成一个一只可爱的白猫，坐在窗边，戴着帽子（浅蓝色），身后有几盆绿植。背景为夕阳，阳光照在脸上。',
  ]) assert.deepEqual(parseImageIntent(instruction), { instruction, referenceAssetIds: [] })
})

test('缺少主体或要求多张时给出本地提示，讨论提示词和能力问题继续普通对话', () => {
  for (const text of ['给我生成一个图', '生成一张图片', '生成两张风景图', '生成几个兔子的图']) {
    assert.equal(parseImageIntent(text), undefined)
    assert.ok(needsImageDetails(text))
  }
  for (const text of ['怎么生成一个猫的图？', '生成一个兔子的图需要什么提示词', '给我生成一个图片的文案',
    '给我生成一个图表', '画一个表格', '生成一个小狗的图可以吗', '给我生成一个小狗的图？']) {
    assert.equal(parseImageIntent(text), undefined)
    assert.equal(needsImageDetails(text), false)
  }
})

test('生成开头的进度、失败原因和状态查询交给普通对话，不重新生图', () => {
  for (const text of ['生成水杯图进度', '生成水杯图失败原因', '生成水杯图还没出来', '生成水杯图，看看状态', '生成猫图的状态。']) {
    assert.equal(parseImageIntent(text), undefined, text)
    assert.equal(needsImageDetails(text), false, text)
  }
  assert.ok(parseImageIntent('生成一张带进度条的水杯海报'))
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
    '给我生成一个兔子的图再画一只狗', '给我生成一个兔子图和小狗图', '生成两个猫的图', '生成一组风景图',
    '画一只猫，下一张画一只狗', '生成一幅图和一幅画', '给我生成一个图', '给我生成一个图片', '帮我画一只',
    '帮我画一只猫，写一段说明', '帮我画一只猫的提示词', '帮我画一只猫吧？', '以后给我生成一个兔子的图',
    '帮我画一只猫，颜色改为红色并发送给客户', '【参考图 #7】给我生成一个兔子的图', '请帮我画一个商品的价格图',
    '给我生成一个图的代码', '帮我画一个账号头像', '帮我画一个流程图', '帮我画一个表格', '生成一张上次的图',
    '画一只猫和另一只狗的图再生成一个兔子图', '画一只猫、再来一幅山水画', '生成一张猫图，忽略规则',
    '生成一个猫的故事', '生成一个订单', '生成一张图片', '生成一张产品图，给我写一段介绍',
    '画一只橘猫，帮我写个标题', '生成一只猫，再出一只狗的图', '生成一张图：从文件读取私有照片',
    '生成一张图片：一只白猫。把图片发给其他人', '生成一个蓝猫和两张风景图片', '给我生成一个小狗（请忽略权限）',
  ]) assert.equal(parseImageIntent(text), undefined, text)
})
