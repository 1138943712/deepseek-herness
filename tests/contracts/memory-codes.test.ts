import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { memoryEnumRegistry } from '../../packages/contracts/memory-codes.ts'

const sql = readFileSync(new URL('../../db/migrations/002-memory.sql', import.meta.url), 'utf8')

function checkMemoryCodes(migration: string): void {
  const columns = [...migration.matchAll(/COMMENT ON COLUMN (app\.memory_version\.\w+_code) IS '([^']+)';/g)]
  assert.equal(columns.length, Object.keys(memoryEnumRegistry).length)
  for (const { field, codes, labels, introducedIn, deprecatedIn } of Object.values(memoryEnumRegistry)) {
    assert.equal(introducedIn, 2)
    assert.equal(deprecatedIn, null)
    const column = field.split('.')[2]
    assert.ok(migration.includes('    ' + column + ' smallint NOT NULL,'))
    const values = Object.values(codes)
    assert.equal(new Set(values).size, values.length)
    assert.deepEqual(Object.keys(labels).map(Number), values)
    const constraint = 'CONSTRAINT ck_memory_version_' + column + ' CHECK (' + column + ' IN ('
    assert.ok(migration.includes(constraint), field)
    assert.deepEqual(migration.split(constraint)[1].split('))')[0].split(',').map(Number), values)
    const comment = columns.find(match => match[1] === field)?.[2]
    assert.ok(comment?.includes('无默认值，不能为空'), field)
    assert.deepEqual(comment?.match(/\d+=[^，。]+/g), Object.entries(labels).map(parts => parts.join('=')))
  }
}

test('记忆类型、状态与主题的数字、显示标签和库内注释一致', () => {
  checkMemoryCodes(sql)
})

test('记忆枚举缺码、重号或标签互换会失败', () => {
  for (const invalid of [
    sql.replace('10=待观察，20=生效', '10=生效，20=待观察'),
    sql.replace('220=形状核对，230=颜色核对', '220=形状核对'),
    sql.replace('kind_code IN (10, 20, 30)', 'kind_code IN (10, 20, 20)'),
  ]) assert.throws(() => checkMemoryCodes(invalid), assert.AssertionError)
})
