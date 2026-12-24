import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { enumRegistry } from '../../packages/contracts/enums.ts'

const sql = readFileSync(new URL('../../db/migrations/001-isolation.sql', import.meta.url), 'utf8')

// 首版只有一种声明形式。解析失败即阻止发布，不能把未匹配的约束视为已经验证。
function checkEnums(source: string): void {
  const columns = Array.from(source.matchAll(/COMMENT ON COLUMN (app\.\w+\.\w+_code) IS '([^']+)';/g))
  const names = Object.values(enumRegistry).map(entry => entry.field).sort()
  assert.deepEqual(columns.map(match => match[1]).sort(), names)

  for (const { field, codes, labels, nullMeaning } of Object.values(enumRegistry)) {
    const [, table, column] = field.split('.')
    const values = Object.values(codes)
    assert.equal(new Set(values).size, values.length, field)
    assert.equal(Object.keys(labels).length, values.length, field)
    const start = source.indexOf('CREATE TABLE app.' + table + ' (')
    assert.notEqual(start, -1)
    const body = source.slice(start, source.indexOf('\n);', start))
    const definition = body.split('\n').map(line => line.trim()).find(line => line.startsWith(column + ' '))
    assert.equal(definition, column + (nullMeaning ? ' integer,' : ' smallint NOT NULL,'))

    const check = 'CONSTRAINT ck_' + table + '_' + column + ' CHECK (' + column + ' IN ('
    const normalized = body.replace(/\s+/gu, ' ')
    assert.ok(normalized.includes(check), field)
    const constraint = normalized.split(check)[1].split('))')[0]
    assert.deepEqual(constraint.split(',').map(value => Number(value.trim())), values, field)
    const comment = columns.find(match => match[1] === field)?.[2]
    assert.ok(comment, field)
    const mapping = Object.entries(labels).map(([code, label]) => code + '=' + label)
    assert.deepEqual(comment.match(/\d+=[^，。]+/g), mapping, field)
    assert.ok(comment.includes(nullMeaning ? '默认 NULL 表示' + nullMeaning : '无默认值，不能为空'), field)
  }
}

test('数据库数字枚举的列类型、约束、空值和中文注释逐项匹配共享契约', () => {
  checkEnums(sql)
})

test('漏码、重复编码、调换含义或改用字符串均会触发失败', () => {
  for (const wrong of [
    sql.replace('10=启用，20=停用', '10=启用'),
    sql.replace('10=启用，20=停用', '10=停用，20=启用'),
    sql.replace('status_code IN (10, 20)', 'status_code IN (10, 10)'),
    sql.replace('status_code smallint', 'status_code text'),
  ]) {
    assert.throws(() => checkEnums(wrong), assert.AssertionError)
  }
})
