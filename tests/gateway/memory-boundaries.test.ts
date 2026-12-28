import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preferenceQueries } from '../../apps/gateway/preference-tools.ts'
import { needsTaskHistory, parseTask } from '../../apps/gateway/task-context.ts'
import { analyze, memoryDirectives, preferenceContext, relevant } from '../../packages/contracts/memory-rules.ts'

const first = 'A店2盒，B店5盒'
const preference = '以后清单先给汇总'
const image = '以后水杯主图用浅灰背景'
const order = analyze(preference).candidates[0]
const previous = { category: '水杯', shop: 'A店', purpose: '主图', product: 'SKU-X' }

test('本轮禁读会话，清单和生图均不沿用历史，仍可使用本轮材料', () => {
  for (const instruction of [
    '不要读历史会话', '忽略之前的会话', '这次别读上文', '不要翻看上一轮对话',
    '别读刚才的消息', '聊天记录这次不要读', '禁止查询之前的聊天记录', '这次不要查阅历史', '别翻阅历史会话',
  ]) {
    const text = instruction + '，继续整理订单'
    const control = memoryDirectives(text)
    assert.equal(control.discardHistory, true, text)
    assert.equal(control.ignore, false, text)
    assert.equal(needsTaskHistory(text), false, text)
    assert.equal(parseTask([first, text])?.input.rows.length ?? 0, 0, text)
    assert.equal(analyze(instruction + '。刻度画错了', previous).candidates.length, 0, text)
  }
  const fresh = '不要读历史。请给衣服生成场景图'
  const scope = { category: '衣服', shop: '', purpose: '场景图', platform: '', product: '' }
  assert.deepEqual(analyze(fresh, previous).scope, scope)
  assert.deepEqual(preferenceContext(fresh, previous)?.scope, scope)
  assert.equal(parseTask([first, '照旧，继续整理订单'])?.input.rows.length, 2)
})

test('只禁读个人偏好时保留订单素材，同时拒绝预召回、工具补查和学习', () => {
  for (const instruction of [
    '不要读我的偏好', '这次不要读我的记忆', '别读我的历史偏好', '本轮不要读取个人记忆',
    '不要查阅我之前保存的习惯', '我的偏好这次先别读', '不要读以前的个人偏好',
  ]) {
    const text = instruction + '，整理订单'
    const control = memoryDirectives(text)
    assert.equal(control.ignore, true, text)
    assert.equal(control.discardHistory, false, text)
    assert.equal(parseTask([first, text])?.input.rows.length, 2, text)
    assert.equal(preferenceContext(text), undefined, text)
    assert.equal(relevant(order, text + '清单', analyze(text)), false, text)
    assert.deepEqual(preferenceQueries({ text, sessionKey: 'test', eventKey: 'test' }, []).access()?.topics ?? [], [], text)
    assert.deepEqual(analyze(instruction + '\n' + preference).candidates, [], text)
  }
  for (const text of ['不要读历史和我的偏好', '别读取偏好以及历史会话', '只读本条消息', '不要读上文。\n不要读我的偏好',
    '不要读会话历史和长期记忆', '历史和记忆都别读', '记忆和历史会话这次都别读']) {
    assert.equal(memoryDirectives(text).ignore, true, text)
    assert.equal(memoryDirectives(text).discardHistory, true, text)
  }
  const next = '照旧，按我的偏好整理清单'
  assert.ok(relevant(order, next, analyze(next)))
})

test('否定宾语、引语、转述和双重否定不误关记忆或历史', () => {
  for (const text of [
    '别用表格，按我的偏好整理历史订单', '不要读订单数量，按原有习惯统计', '不要存图片。照旧整理订单',
    '“不要读历史和我的偏好”', '示例：不要读历史会话', '同事说不要读历史。请继续整理订单',
    '不要忽略历史会话', '并非不要读上文', '不是让你不要读我的偏好', '不是不让你读我的记忆',
    '别忘了读之前的会话', '这次不用修改我的偏好',
  ]) {
    const control = memoryDirectives(text)
    assert.equal(control.ignore, false, text)
    assert.equal(control.discardHistory, false, text)
  }
})

test('识别同事转述时不放开跨账号查询', () => {
  for (const text of ['查同事的偏好', '按别人的习惯整理订单', '查询其他员工的记忆']) {
    assert.equal(memoryDirectives(text).ignore, true, text)
    assert.equal(preferenceContext(text), undefined, text)
    assert.deepEqual(preferenceQueries({ text, sessionKey: 'test', eventKey: 'test' }, []).access()?.topics ?? [], [], text)
  }
})

test('拒绝保存约束整条消息中的个人、生图和纠正候选，不隐含禁读', () => {
  for (const veto of [
    '不要记到长期记忆里', '不要记住我刚才说的', '这条不用存', '不要在记忆中保存以下内容',
    '别把这段话写入个人记忆', '请不要保存我的偏好', '不要将这些内容存为长期偏好',
    '不要记下来', '请勿学习', '这次不记', '不允许记录这条消息', '拒绝保存',
    '不要把我的这条偏好保存下来', '请不要在长期记忆中记住这条', '请不要写到我的偏好中',
    '不要把它当成我的偏好', '不要作为长期记忆',
  ]) {
    assert.equal(memoryDirectives(veto).ignore, false, veto)
    for (const text of [preference + '。' + veto, veto + '\n' + image, '不对，应该分开统计；' + veto]) {
      assert.deepEqual(analyze(text).candidates, [], text)
    }
  }
  for (const mention of ['“不要记到长期记忆里”', '「同事说的」', '不是让你不要保存', '不要保存图片']) {
    assert.equal(analyze(mention + '。' + preference).candidates[0]?.ruleText, order.ruleText, mention)
  }
})

test('转述和否认归属跨句、跨行阻止学习，后续本人独立设置仍生效', () => {
  for (const source of [
    '这是同事的要求，不是我的', '这是同事说的', '以下是同事的原话', '我只是转述',
    '这是别人的偏好', '这不是我的要求', '这是客户提出的要求', '这是其他员工说的',
    '我只是代同事转达', '这是同事想要的', '并非我个人偏好', '以下是客户的话',
  ]) {
    for (const text of [source + '。' + preference, image + '\n' + source, '不对，应该分开统计。' + source]) {
      assert.deepEqual(analyze(text).candidates, [], text)
    }
  }
  assert.equal(analyze(preference).candidates[0]?.ruleText, '清单先给汇总')
  assert.equal(analyze(image).candidates[0]?.ruleText, '浅灰背景')
})
