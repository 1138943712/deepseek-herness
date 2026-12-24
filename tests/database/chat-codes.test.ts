import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ChatStatus, chatEnumRegistry } from '../../packages/contracts/chat-codes.ts'

const sql = readFileSync(new URL('../../db/migrations/006-chat-usage.sql', import.meta.url), 'utf8')

function checkStatus(migration: string) {
  const { field, labels } = chatEnumRegistry.statusCode
  const codes = Object.values(ChatStatus)
  assert.equal(new Set(codes).size, codes.length)
  assert.deepEqual(Object.keys(labels).map(Number), codes)
  assert.equal(field, 'app.chat_usage.status_code')
  assert.ok(migration.includes('    status_code smallint NOT NULL,'))
  const check = 'CONSTRAINT ck_chat_usage_status_code CHECK (status_code IN ('
  assert.deepEqual(migration.split(check)[1]?.split('))')[0].split(',').map(Number), codes)
  const note = migration.split('COMMENT ON COLUMN ' + field + " IS '")[1]?.split("';")[0]
  assert.ok(note?.includes('无默认值，不能为空'))
  assert.deepEqual(note?.match(/\d+=[^，。]+/g), Object.entries(labels).map(parts => parts.join('=')))
}

test('普通对话用量的状态、允许值与中文注释须一致', () => {
  checkStatus(sql)
  for (const invalid of [
    sql.replace('10, 20, 30))', '10, 20))'),
    sql.replace('10, 20, 30))', '10, 20, 20))'),
    sql.replace('20=已完成，30=失败或结果不明', '20=失败或结果不明，30=已完成'),
    sql.replace('30=失败或结果不明', ''),
  ]) assert.throws(() => checkStatus(invalid), assert.AssertionError)
})
