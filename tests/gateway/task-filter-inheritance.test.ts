import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTask } from '../../apps/gateway/task-context.ts'
import { aggregate, selectRows, taskOptions } from '../../apps/gateway/task-data-rows.ts'

const list='甲17盒，乙29盒，丙8盒'
function total(...messages:string[]) {
  const task=parseTask([list,...messages])
  assert.ok(task && !task.clarify)
  const options=taskOptions(messages.at(-1)+'，'+task.directives)
  return aggregate(selectRows(task.input.rows,options),options).totals[0]?.quantity
}

test('后置筛选和过滤的数量单位在编辑清单后继续生效',()=>{
  for(const instruction of ['按数量大于10盒筛选','按数量大于10过滤','按数量大于10盒进行筛选']) {
    assert.equal(total(instruction),'46')
    assert.equal(total(instruction,'再加丁12盒'),'58')
    assert.equal(total(instruction,'再加丁12盒','取消筛选'),'66')
    assert.equal(total(instruction,'再加丁12盒','筛选数量小于13盒','继续整理'),'20')
  }
})

test('无法执行的筛选不在编辑后悄悄消失，也不从或条件推断交集',()=>{
  for(const instruction of ['数量大于10箱筛选','按数量大于10火星筛选','按数量大于筛选',
    '按数量大于10盒且小于筛选','数量大于20或者小于10盒筛选','数量>=20盒或数量<=8盒筛选']) {
    assert.throws(()=>total(instruction),/筛选|单位|范围/u)
    assert.throws(()=>total(instruction,'再加丁12盒'),/筛选|单位|范围/u)
  }
})
