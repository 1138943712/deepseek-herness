import assert from 'node:assert/strict'
import test from 'node:test'
import { parseImageIntent, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { imageDecision } from '../../apps/gateway/image-intent.ts'

test('明确查询已有图片必须以本轮回执为准，即使本会话还没有图片', () => {
  for (const question of [
    '图好了吗？', '刚才那张为什么一直没出来？', '最新一张图的结果怎么样？', '上一张进度呢？',
    '查询本会话的生图记录', '我的主图失败原因是什么', '核实最近两张里较早那张，已经保存好了吗？',
    '查一下图片状态', '生成水杯图进度', '图\u200b片生成完成了没？', '海报做完了吗？', 'check my image status',
    '刚画的那张怎么样了？','刚才那张有没有保存下来？','我有哪些生图记录？',
    '只查上一张的详情','只看上一张的详情','只查最新一条详情','查倒数第二张的详情',
  ]) {
    assert.ok(requiresImageEvidence(question),question)
    assert.equal(parseImageIntent(question),undefined,question)
    assert.equal(imageDecision({action:'edit',description:question},question),undefined,question)
  }
  assert.ok(requiresImageEvidence('进度呢？',true))
  assert.ok(!requiresImageEvidence('进度呢？',false))
})

test('查图教程、引用、普通咨询和其他业务进度不要求本轮图片回执', () => {
  for (const question of [
    '如何查看图片进度？', '怎么查看生图状态', '图片生成失败了该怎么办？', '生图状态有哪些？',
    '帮我把“图好了吗”翻译成英文', '教我查询生图记录', '查一下物流状态', '看看项目进度',
    '帮我生成一张带进度条的水杯海报', '把上一张背景换成海边', '这个图表的结果如何？',
    '图片生成失败一般是什么原因？','画一张展示设备状态的海报',
  ]) assert.ok(!requiresImageEvidence(question,true),question)
})
