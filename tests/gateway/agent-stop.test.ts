import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { PoolClient } from 'pg'
import { stopAgentReceipt } from '../../apps/gateway/agent-display.ts'
import { digest } from '../../apps/gateway/memory-store.ts'
import { Rejected, type Store } from '../../apps/gateway/store.ts'
import { RecoveryStatus, RunStage } from '../../packages/contracts/agent-recovery.ts'
import { agentStepCodes } from '../../packages/contracts/agent-settings.ts'
import type { VerifiedTurn } from '../../packages/contracts/agent-source.ts'
import { Reason } from '../../packages/contracts/enums.ts'

const input={sessionId:'session',eventId:'message',turn:3}
const original={eventId:input.eventId,turn:input.turn,marker:randomUUID(),inputHash:digest(input.sessionId,input.eventId,'合成问题')}
const event=digest('chat',input.sessionId,input.eventId)
const user={employeeId:'101',version:2,valid:async()=>true}
const denied=(code:number)=>(error:unknown)=>error instanceof Rejected && error.code===code

function fixture(stage:number=RunStage.Ready) {
  const history:string[]=[]
  const store:Pick<Store,'transaction'>={
    async transaction(binding,run) {
      history.push('begin')
      const result=await run({
        async query(sql:string,values:unknown[]) {
          if(sql.startsWith('SELECT')) {
            history.push('lock')
            assert.match(sql,/employee_id=\$1 AND auth_version=\$2 AND marker=\$3 AND event_key=\$4 AND input_hash=\$5 FOR UPDATE/u)
            assert.deepEqual(values.slice(0,2),[binding.employeeId,binding.version])
            const matches=values[0]===user.employeeId && values[1]===user.version && values[2]===original.marker &&
              values[3]===event && values[4]===original.inputHash
            return {rowCount:matches?1:0,rows:matches?[{stage_code:stage}]:[]}
          }
          if(sql.startsWith('UPDATE')) {
            history.push('cancel')
            assert.match(sql,/UPDATE app.agent_run/u)
            assert.deepEqual(values,[user.employeeId,original.marker,RunStage.Cancelled,user.version,null])
            stage=RunStage.Cancelled
            return {rowCount:1,rows:[{event_key:event,step_no:2}]}
          }
          history.push('audit')
          assert.match(sql,/INSERT INTO app.agent_step_event/u)
          assert.deepEqual(values,[event,2,agentStepCodes.cancelled,null,null])
          return {rowCount:1}
        },
      } as unknown as PoolClient)
      history.push('commit')
      return result
    },
  }
  const cancel=(marker:string)=>{
    assert.equal(marker,original.marker)
    history.push('abort')
  }
  async function detached(sessionId:string,before?:number) {
    history.push('read')
    assert.equal(sessionId,input.sessionId)
    assert.equal(before,input.turn+1)
    return [original]
  }
  return {history,store,cancel,detached}
}

for(const stage of [RunStage.Ready,RunStage.Sending]) test('本人原任务加锁核实并提交取消后才通知执行者，重复点击不重复通知 '+stage,async()=>{
  const {history,store,cancel,detached}=fixture(stage)
  assert.equal(await stopAgentReceipt(input,user,store,cancel,detached),undefined)
  assert.deepEqual(history,['read','begin','lock','cancel','audit','commit','abort'])
  history.length=0
  await stopAgentReceipt(input,user,store,cancel,detached)
  assert.deepEqual(history,['read','begin','lock','commit'])
})

test('不接受凭据、员工编号、授权版本、额外字段、非整数轮次或无效来源标识',async()=>{
  const {history,store,cancel,detached}=fixture()
  for(const invalid of [null,{},[input],{...input,marker:original.marker},{...input,inputHash:original.inputHash},
    {...input,employeeId:'101'},{...input,version:2},{...input,extra:false},{...input,sessionId:''},{...input,eventId:'\n'},
    {...input,eventId:'m'.repeat(257)},...['3',0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER].map(turn=>({...input,turn}))]) {
    await assert.rejects(stopAgentReceipt(invalid,user,store,cancel,detached),denied(Reason.InvalidField))
  }
  assert.deepEqual(history,[])
})

test('跨员工、授权版本、会话、消息、轮次、摘要或工作区凭据均按不存在处理',async()=>{
  const {history,store,cancel}=fixture()
  const archived:VerifiedTurn={...original,saved:{statusCode:RecoveryStatus.Completed,reply:'已交付',progress:[]}}
  for(const session of [{...user,employeeId:'102'},{...user,version:3}])
    await assert.rejects(stopAgentReceipt(input,session,store,cancel,async()=>[original]),denied(Reason.NotFound))
  await assert.rejects(stopAgentReceipt({...input,sessionId:'another'},user,store,cancel,async()=>[original]),denied(Reason.NotFound))
  for(const refs of [[],[original,original],[archived],[{...original,eventId:'another'}],[{...original,turn:4}],
    [{...original,inputHash:digest('changed')}],[{...original,marker:randomUUID()}]]) {
    await assert.rejects(stopAgentReceipt(input,user,store,cancel,async()=>refs),denied(Reason.NotFound))
  }
  assert.ok(!history.includes('cancel') && !history.includes('abort'))
})

test('待交付、已交付、未知、过期和失效的任务均不能被迟到的停止请求覆盖',async()=>{
  for(const stage of [RunStage.WaitingDelivery,RunStage.Delivered,RunStage.Unconfirmed,RunStage.Expired,RunStage.Invalidated,999]) {
    const {history,store,cancel,detached}=fixture(stage)
    await assert.rejects(stopAgentReceipt(input,user,store,cancel,detached),denied(Reason.NotFound))
    assert.deepEqual(history,['read','begin','lock'])
  }
})

test('请求开始、查完原话和等待行锁期间登录失效都不能继续停止任务',async()=>{
  for(const when of [1,2,3]) {
    const {history,store,cancel,detached}=fixture()
    let checks=0
    const current={...user,valid:async()=>++checks!==when}
    await assert.rejects(stopAgentReceipt(input,current,store,cancel,detached),denied(Reason.Unauthenticated))
    assert.equal(checks,when)
    assert.deepEqual(history,when===1?[]:when===2?['read']:['read','begin','lock'])
  }
})

test('数据库提交失败时不通知进程，工作区超时不能绕过原话核验',async()=>{
  const {history,store,cancel,detached}=fixture()
  await assert.rejects(stopAgentReceipt(input,user,store,cancel,async()=>{throw Error('工作区超时')}),/工作区超时/u)
  assert.deepEqual(history,[])
  const broken:Pick<Store,'transaction'>={async transaction(binding,run) {
    return store.transaction(binding,async db=>{await run(db);throw Error('模拟回滚')})
  }}
  await assert.rejects(stopAgentReceipt(input,user,broken,cancel,detached),/模拟回滚/u)
  assert.deepEqual(history,['read','begin','lock','cancel','audit'])
})
