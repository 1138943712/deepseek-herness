import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { verifyPart, loadPoint } from '../../scripts/pilot-backup.ts'

test('本机恢复文件可直接读取，拒绝截断、等长改写、空文件和非法路径',()=>{
  const data=Buffer.from('only-synthetic-checkpoint')
  const entry={bytes:data.length,sha:createHash('sha256').update(data).digest('hex')}
  assert.deepEqual(verifyPart(data,entry),data)
  assert.throws(()=>verifyPart(data.subarray(1),entry))
  const changed=Buffer.from(data)
  changed[0]^=1
  assert.throws(()=>verifyPart(changed,entry))
  assert.throws(()=>verifyPart(Buffer.alloc(0),{bytes:0,sha:createHash('sha256').digest('hex')}))
  assert.throws(()=>loadPoint('../fixture'))
})
