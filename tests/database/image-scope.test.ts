import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ImageScope, imageScopeRegistry } from '../../packages/contracts/image-scope.ts'

const sql = readFileSync(new URL('../../db/migrations/007-image-scope.sql', import.meta.url), 'utf8')

function checkScope(source: string) {
  const { field, labels, nullMeaning } = imageScopeRegistry.requestScopeCode
  const codes = Object.values(ImageScope)
  assert.equal(new Set(codes).size, codes.length)
  assert.deepEqual(Object.keys(labels).map(Number), codes)
  assert.ok(source.includes('ADD COLUMN request_scope_code smallint,'))
  const check = 'CONSTRAINT ck_image_task_request_scope_code CHECK (request_scope_code IN ('
  assert.deepEqual(source.split(check)[1]?.split('))')[0].split(',').map(Number), codes)
  const note = source.split('COMMENT ON COLUMN ' + field + " IS '")[1]?.split("';")[0]
  assert.deepEqual(note?.match(/\d+=[^，。]+/g), Object.entries(labels).map(parts => parts.join('=')))
  assert.ok(note?.includes('默认 NULL 表示' + nullMeaning))
}

test('本人自助生图用途与共享字典一致，兼容任务保持空值', () => {
  checkScope(sql)
  for (const invalid of [
    sql.replace('request_scope_code IN (20)', 'request_scope_code IN (20, 20)'),
    sql.replace('20=本人自助真实生图', '20=旧验收'),
    sql.replace('默认 NULL 表示兼容', '默认 NULL 表示新建'),
  ]) assert.throws(() => checkScope(invalid), assert.AssertionError)
})
