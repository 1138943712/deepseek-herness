import assert from 'node:assert/strict'
import test from 'node:test'
import { cases,suiteId,summarize,type Score } from './agent-benchmark.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'

const sample:Score[]=cases.map(({id,slot},i)=>({id,slot,passed:i%2===0,elapsedMs:1000*(i+1),
  calls:2,input:100,output:50,estimatedCny:'0.0000000001'}))

test('固定八题包含两个员工的独立预算及排班案例，不追加记忆或生图',()=>{
  assert.equal(suiteId,'a6cf698cd9cbc7abc557541124061deda59d02a30eb980c67f0e056cd52ec02f')
  assert.equal(new Set(cases.map(c=>c.id)).size,8)
  for(const slot of ['a','b']) for(const area of ['B','S'])
    assert.equal(cases.filter(c=>c.slot===slot && c.id.startsWith(area)).length,2)
  for(const item of cases) {
    assert.ok(['chat','task'].includes(intentRoute(item.question)))
    assert.deepEqual(analyze(item.question).candidates,[])
  }
})
test('零分仍计时和估价，不允许错位、缺题、账号替换或按零推断缺失的计数和费用',()=>{
  assert.deepEqual(summarize(sample),{total:8,correct:4,accuracy:0.5,calls:16,input:800,output:400,
    meanMs:4500,medianMs:4500,priced:8,estimatedCny:'0.0000000008'})
  assert.throws(()=>summarize(sample.slice(1)))
  assert.throws(()=>summarize(sample.toReversed()))
  for(const change of [{slot:'b'},{estimatedCny:'-1.0000000000'},{elapsedMs:-1},{input:0.1}])
    assert.throws(()=>summarize([{...sample[0],...change},...sample.slice(1)]))
  const partial=summarize([{...sample[0],input:null,estimatedCny:null},...sample.slice(1)])
  assert.equal(partial.priced,7)
  assert.equal(partial.input,null)
  assert.equal(partial.estimatedCny,null)
})
