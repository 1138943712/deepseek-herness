import assert from 'node:assert/strict'
import test from 'node:test'
import { isAttempts, positions, matchesUsage, type Attempt } from '../../apps/gateway/team-attempts.ts'
import { isChatProgress,progressText } from '../../packages/contracts/chat-progress.ts'

const first:Attempt={start:2,templates:[26,26,26],failed:[0,2],signature:'a'.repeat(64),until:Date.now()+2000}
const second:Attempt={...first,start:7,templates:[28],failed:[0]}

test('真实步号映射保持组序，已完成的分工不进入待重试队列',()=>{
  assert.ok(isAttempts([first,second]))
  assert.deepEqual(positions({step:5,attempts:[first]})?.pending,first)
  const retry=positions({step:7,attempts:[first]})
  assert.ok(retry)
  assert.equal(retry.step,5)
  assert.deepEqual([1,2,3,4,5].map(retry.number),[1,5,3,6,7])
  const final=positions({step:9,attempts:[first,second]})
  assert.ok(final)
  assert.equal(final.extra,3)
  assert.deepEqual([1,2,3,4,5,6].map(final.number),[1,5,3,6,8,9])
  assert.equal(positions({step:6,attempts:[first]}),undefined)
  assert.equal(positions({step:4,attempts:[first]}),undefined)
})

for(const invalid of [{start:0},{templates:[31]},{failed:[-1]},{failed:[3]},{failed:[0,0]},{failed:[1,0]},
  {failed:[]},{until:NaN},{until:0},{signature:'fake'},{extra:'材料'}])
  test('无效的重试标记不能作为新请求依据 '+JSON.stringify(invalid),()=>{
    assert.equal(isAttempts([{...first,...invalid}]),false)
  })

test('拒绝重叠或突破第 12 步的重试批次',()=>{
  assert.equal(isAttempts([first,{...second,start:6}]),false)
  assert.equal(isAttempts([{...second,start:32}]),false)
  assert.equal(isAttempts([{...second,start:11}]),true)
})

test('状态 30 本身不能授权补发，成功计量、失败证据和原模型必须同时匹配',()=>{
  const layout=positions({step:5,attempts:[first]})!
  const rows=[34,26,26,26].map((template_version,i)=>({template_version,step_no:i+1,
    status_code:i%2?30:20,refused:!!(i%2),model_id:'test'}))
  assert.equal(matchesUsage(layout,[34],rows,'test'),true)
  for(const change of [{refused:false},{step_no:1},{template_version:27},{model_id:'different'},{status_code:10},{status_code:20}])
    assert.equal(matchesUsage(layout,[34],rows.map((r,i)=>i===3?{...r,...change}:r),'test'),false)
  assert.equal(matchesUsage(layout,[34],rows.map((r,i)=>i===2?{...r,status_code:30}:r),'test'),false)
})

test('公开重试进度仅含固定操作码，无供应商详情或分支文本',()=>{
  const event={kindCode:50,operationCode:390,phaseCode:20} as const
  assert.equal(isChatProgress(event),true)
  assert.equal(isChatProgress({...event,phaseCode:10}),false)
  assert.equal(isChatProgress({...event,error:'内部错误详情'}),false)
  assert.match(progressText(event),/仅重试失败项/u)
})
