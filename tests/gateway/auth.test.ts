import assert from 'node:assert/strict'
import { scryptSync } from 'node:crypto'
import { test } from 'node:test'
import { loginFields } from '../../packages/contracts/session.ts'
import { verifyPassword } from '../../apps/gateway/auth.ts'

test('登录契约拒绝自报员工、实例和非字符串凭据', () => {
  const form = {username:'test-a',password:'synthetic-only'}
  assert.deepEqual(loginFields(form),form)
  for (const input of [null,[],{}, {...form,employeeId:'102'}, {...form,slot:'b'},
    {...form,password:3}, {...form,username:'  '}, {...form,password:'a'.repeat(257)}]) {
    assert.equal(loginFields(input),null)
  }
})

test('密码校验支持正确密码并拒绝错误密码或损坏配置', async () => {
  const salt = 'ac'.repeat(16)
  const hash = scryptSync('sample', salt, 64, { N:131072, r:8, p:1, maxmem:192*1024*1024 })
  const record = salt + '.' + hash.toString('hex')
  assert.equal(await verifyPassword('sample', record),true)
  assert.equal(await verifyPassword('different', record),false)
  await assert.rejects(verifyPassword('sample', ''))
})
