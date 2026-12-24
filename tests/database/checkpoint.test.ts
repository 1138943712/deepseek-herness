import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { seal, unseal, loadPoint } from '../../scripts/pilot-backup.ts'

test('本机恢复点仅允许同一编号和密钥，拒绝截断、改写及非法路径',()=>{
  const key=randomBytes(32)
  const data=Buffer.from('only-synthetic-checkpoint')
  const file=seal(data,key,'fixture')
  assert.ok(!file.includes(data))
  assert.deepEqual(unseal(file,key,'fixture'),data)
  assert.throws(()=>unseal(file,key,'other'))
  assert.throws(()=>unseal(file,randomBytes(32),'fixture'))
  assert.throws(()=>unseal(file.subarray(1),key,'fixture'))
  file[file.length-1]^=1
  assert.throws(()=>unseal(file,key,'fixture'))
  assert.throws(()=>loadPoint('../fixture'))
})
