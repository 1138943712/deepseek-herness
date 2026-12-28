import { test } from 'node:test'
import assert from 'node:assert/strict'
import { completeChat } from '../../apps/gateway/deepseek-chat.ts'

test('自动匹配与工具序号分别核实，拒绝未读取、重复、越界及非整数声明',async()=>{
  const run=(extra:object)=>completeChat('synthetic-only','整理清单',['先列明细'],[],
    new AbortController().signal,async()=>Response.json({choices:[{finish_reason:'stop',message:{
      role:'assistant',content:JSON.stringify({action:'chat',answer:'甲一件',...extra})}}]}),
    0,{messages:[],access:[],memory:{inquiry:false,topics:[],indexes:[],supplied:[2]}})
  const both=await run({applied:[2],matched:[1]})
  assert.deepEqual(both.matched,[1])
  assert.deepEqual(both.applied,[2])
  assert.equal((await run({})).matched,undefined)
  for(const invalid of [{applied:[1]},{matched:[2]},{matched:[0]},{matched:['1']},{matched:[1,1]},
    {matched:[1.1]},{applied:[2,2]},{matched:1},{matched:[1],unknown:3}])
    assert.equal((await run(invalid)).answer,undefined)
})
