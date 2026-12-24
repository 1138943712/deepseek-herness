import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ReviewStatus, reviewEnumRegistry } from '../../packages/contracts/review-codes.ts'

const sql = readFileSync(new URL('../../db/migrations/003-review.sql', import.meta.url), 'utf8')
const { field, labels } = reviewEnumRegistry.statusCode

function checkStatus(migration: string): void {
  const values = Object.values(ReviewStatus)
  assert.equal(new Set(values).size, values.length)
  assert.deepEqual(Object.keys(labels).map(Number), values)
  assert.equal(field, 'app.memory_review.status_code')
  assert.ok(migration.includes('    status_code smallint NOT NULL,'))
  const check = 'CONSTRAINT ck_memory_review_status_code CHECK (status_code IN ('
  assert.ok(migration.includes(check))
  assert.deepEqual(migration.split(check)[1].split('))')[0].split(',').map(Number), values)
  const comment = migration.split('COMMENT ON COLUMN ' + field + " IS '")[1]?.split("';")[0]
  assert.ok(comment?.includes('无默认值，不能为空'))
  assert.deepEqual(comment?.match(/\d+=[^，。]+/g), Object.entries(labels).map(parts => parts.join('=')))
}

test('整理任务六种数字状态、数据库约束与标签一致', () => {
  checkStatus(sql)
})

test('缺失终态、重复编码和交换标签均不能通过契约检查', () => {
  for (const invalid of [
    sql.replace('50, 60))', '50))'),
    sql.replace('50, 60))', '50, 50))'),
    sql.replace('50=失败，60=已取消', '50=已取消，60=失败'),
  ]) assert.throws(() => checkStatus(invalid), assert.AssertionError)
})
