import assert from 'node:assert/strict'
import test from 'node:test'
import { isChatProgress,progressText,taskLabels } from '../../packages/contracts/chat-progress.ts'
import { isRecoveryData,RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'

for(const operationCode of [400,410,420] as const) test('干预事件只记录一次控制动作，不接受任务原文 '+operationCode,()=>{
  const event={kindCode:50,operationCode,phaseCode:20} as const
  assert.ok(isChatProgress(event))
  assert.equal(progressText(event),taskLabels[operationCode])
  assert.ok(isRecoveryData({statusCode:RecoveryStatus.Working,reply:'',progress:[event]}))
  for(const extra of [{phaseCode:10},{phaseCode:30},{operationCode:String(operationCode)},{amendment:'private'}])
    assert.equal(isChatProgress({...event,...extra}),false)
})

for(const operationCode of [450,460] as const) test('只读数据源进度不携带服务地址或原始结果 '+operationCode,()=>{
  for(const phaseCode of [10,20,30] as const) {
    const event={kindCode:50,operationCode,phaseCode} as const
    assert.ok(isChatProgress(event))
    assert.match(progressText(event),/进行中|已完成|已停止/u)
    assert.equal(isChatProgress({...event,url:'private'}),false)
    assert.equal(isChatProgress({...event,result:{}}),false)
  }
})
