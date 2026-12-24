import { test } from 'node:test'
import assert from 'node:assert/strict'
import { origins, verifyLink } from '../../scripts/launch.ts'

test('入口只接受本槽的本机根路径和完整令牌', () => {
  const link = origins.a + '/?token=' + 'x'.repeat(43)
  assert.equal(verifyLink('a', link), link)
  assert.throws(() => verifyLink('b', link))
  for (const value of [link + '&extra=1', link.slice(0, -1), link.slice(0, -1) + '"',
    link.replace('127.0.0.1', 'example.invalid')]) {
    assert.throws(() => verifyLink('a', value))
  }
})
