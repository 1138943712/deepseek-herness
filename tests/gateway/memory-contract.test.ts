import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { parseMemory } from '../../packages/contracts/memory.ts'

const url = (suffix='') => new URL('http://localhost/api/v1/memories'+suffix)
test('记忆接口只接受本人可变字段，版本号和状态都是整数',()=>{
  const input = {text:'以后清单先给汇总',sessionId:randomUUID(),eventId:randomUUID()}
  assert.deepEqual(parseMemory('POST',url(),input),{action:'add',input})
  for (const extra of [{employeeId:'101'},{statusCode:20},{text:'过'.repeat(2001)},{sessionId:''}]) {
    assert.equal(parseMemory('POST',url(),{...input,...extra}),undefined)
  }
  const edit = (value:unknown)=>parseMemory('PATCH',url('/812'),value)
  assert.deepEqual(edit({versionNo:1,statusCode:30}),{action:'status',memoryId:'812',versionNo:1,statusCode:30})
  for (const extra of [{statusCode:'20'},{statusCode:99},{versionNo:'1'},{versionNo:0},{ruleText:'新内容'},{employeeId:'102'}]) {
    assert.equal(edit({versionNo:1,statusCode:20,...extra}),undefined)
  }
  assert.equal(parseMemory('DELETE',url('/812'),{}),undefined)
  assert.equal(parseMemory('DELETE',url('/812'),{versionNo:1})?.action,'remove')
})
test('记忆分页和筛选拒绝额外条件、越界编号及混用游标',()=>{
  assert.deepEqual(parseMemory('GET',url('?kindCode=20')),{action:'list',page:{pageNum:1,pageSize:20,kindCode:20}})
  for (const suffix of ['?pageSize=101','?cursor=1','?employeeId=101','?kindCode=10&kindCode=20','?pageNum=0','/9223372036854775808','/12?x=1']) {
    assert.equal(parseMemory('GET',url(suffix)),undefined)
  }
})
