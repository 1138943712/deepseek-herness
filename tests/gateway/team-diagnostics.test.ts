import assert from 'node:assert/strict'
import test from 'node:test'
import { batchFailures } from '../../apps/gateway/team-diagnostics.ts'
import { agentStepCodes } from '../../packages/contracts/agent-settings.ts'

test('同批角色各记本步错误，取消和成功都不能记作其他角色的失败',()=>{
  const results=batchFailures(2,[
    {},{failure:'invalid_arguments',diagnostic:'nonempty_args'},{failure:'timeout'},
    {failure:'forbidden',diagnostic:'multiple_calls'},{failure:'unavailable'},
  ])
  assert.deepEqual(results.details.map(({step,kind})=>[step,agentStepCodes[kind]]),[[3,50],[3,180],[5,60],[5,200]])
  assert.deepEqual(results.stops,[
    {step:3,cause:'unconfirmed'},{step:4,cause:'timeout'},
    {step:5,cause:'unconfirmed'},{step:6,cause:'unavailable'},
  ])
  assert.deepEqual(batchFailures(1,[{failure:'cancelled'},{}]),{details:[],stops:[]})
})

test('诊断事件仅含步骤及固定类别，不能保存模型文本、异常信息和临时字段',()=>{
  const result={failure:'unconfirmed',diagnostic:'bad_reply',content:'不能传出的标记',reason:'私有信息'} as const
  assert.deepEqual(batchFailures(1,[result]),{
    details:[{step:1,kind:'bad_reply'}],stops:[{step:1,cause:'unconfirmed'}],
  })
})
