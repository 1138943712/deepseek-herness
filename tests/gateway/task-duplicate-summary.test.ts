import assert from 'node:assert/strict'
import test from 'node:test'
import { parseTask } from '../../apps/gateway/task-context.ts'
import { validateTaskAnswer } from '../../apps/gateway/task-validation.ts'

const list='甲10盒，甲15盒，乙20盒'
test('只要汇总并查重保留原行号，不能默默去重或展开明细',()=>{
  const task=parseTask([list])
  assert.ok(task)
  const answer=validateTaskAnswer('只要汇总并查重',task.input,'45盒')
  assert.ok(answer.verified && answer.corrected)
  assert.match(answer.answer,/45盒.*\n.*甲.*第1、2行/u)
  assert.doesNotMatch(answer.answer,/甲10盒|甲15盒|乙20盒/u)
  assert.equal(validateTaskAnswer('只要汇总',task.input,'').answer,'45盒')
})
