import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { enumRegistry, Reason } from '../../packages/contracts/enums.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage } from '../../packages/contracts/image.ts'

const sql = readFileSync(new URL('../../db/migrations/004-image.sql', import.meta.url), 'utf8')
const mappings = [
  ['execution_mode_code', ImageMode, ['模拟', '真实'], 'smallint NOT NULL'],
  ['input_type_code', ImageInputType, ['文生图', '参考图生图'], 'smallint NOT NULL'],
  ['stage_code', ImageStage, ['已登记', '提交中', '核对中', '归档中', '已结束'], 'smallint NOT NULL'],
  ['result_code', ImageResult, ['成功', '明确失败', '结果未知'], 'smallint'],
  ['failure_code', Reason, Object.values(enumRegistry.reasonCode.labels), 'integer'],
] as const

function checkImageCodes(source: string) {
  assert.equal((source.match(/^COMMENT ON COLUMN app\.\w+\.\w+_code /gm) ?? []).length, mappings.length)
  for (const [name, dictionary, labels, type] of mappings) {
    const codes = Object.values(dictionary)
    assert.equal(new Set(codes).size, labels.length)
    assert.ok(source.includes('    ' + name + ' ' + type + ','))
    const values = source.split('CONSTRAINT ck_image_task_' + name + ' CHECK (' + name + ' IN (')[1]
    assert.deepEqual(values?.split('))')[0].split(',').map(Number), codes)
    const comment = source.split('COMMENT ON COLUMN app.image_task.' + name + " IS '")[1]?.split("';")[0]
    assert.ok(comment)
    assert.deepEqual(comment.match(/\d+=[^，。]+/g), codes.map((code, i) => code + '=' + labels[i]))
    assert.ok(comment.includes(type.endsWith('NOT NULL') ? '无默认值，不能为空' : '默认 NULL 表示'))
  }
}

test('生图阶段、结果、输入、模式及失败码均与共享契约逐码对应', () => checkImageCodes(sql))
test('拒绝阶段缺漏、反向解释、类型错误和重复编码', () => {
  for (const invalid of [
    sql.replace('30=核对中，', ''),
    sql.replace('10=模拟，20=真实', '10=真实，20=模拟'),
    sql.replace('stage_code smallint', 'stage_code text'),
    sql.replace('result_code IN (10, 20, 30)', 'result_code IN (10, 20, 20)'),
  ]) assert.throws(() => checkImageCodes(invalid), assert.AssertionError)
})
