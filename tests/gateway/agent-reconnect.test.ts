import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { reconnectChat } from '../../apps/pilot/chat-reconnect.ts'
import type { PoolClient } from 'pg'
import { inlineReceipt, originalReceipts } from '../../apps/gateway/agent-display.ts'
import { digest } from '../../apps/gateway/memory-store.ts'
import { Rejected, type Store } from '../../apps/gateway/store.ts'
import { isInlineReceipt } from '../../packages/contracts/agent-source.ts'
import { RecoveryStatus, type RecoveryData } from '../../packages/contracts/agent-recovery.ts'
import { ChatStep, interruptedChat, type ChatProgress } from '../../packages/contracts/chat-progress.ts'

const marker=randomUUID()
const signal=new AbortController().signal
const list={kindCode:ChatStep.MemoryList,count:1}
const detail={kindCode:ChatStep.MemoryDetail,index:1,found:true}
const done:RecoveryData={statusCode:RecoveryStatus.Completed,reply:'模拟回答',progress:[list,detail]}
const ongoing:RecoveryData={statusCode:RecoveryStatus.Working,reply:'',progress:[list]}
const receipt=(data:unknown)=>({status:200,body:JSON.stringify({code:200,data,message:'已处理'})})
const immediately=async()=>{}
const failed=async():Promise<never>=>{throw Error('连接已关闭')}

test('网关离线后只读查询原任务，按顺序续传未显示过的工具进度，最终文本交给同一轮',async()=>{
  let initial=0,checks=0
  const progress:ChatProgress[]=[]
  const run=reconnectChat(async(id,s,emit)=>{
    initial++
    assert.equal(id,marker)
    assert.equal(s,signal)
    emit?.(list)
    return failed()
  },async(path,body,s)=>{
    assert.equal(path,'/api/v1/agent/recover')
    assert.deepEqual(body,{marker})
    assert.equal(s?.aborted,false)
    switch(++checks) {
      case 1:return failed()
      case 2:return {status:503,body:''}
      case 3:return receipt(ongoing)
      case 4:return receipt({...ongoing,progress:[list,detail]})
      default:return receipt(done)
    }
  },immediately)
  assert.deepEqual(await run(marker,signal,item=>progress.push(item)),{reply:done.reply,local:false})
  assert.equal(initial,1)
  assert.equal(checks,5)
  assert.deepEqual(progress,[list,detail])
})

test('交付成功时不额外查询，宿主流中止和用户停止时不重发模型请求',async()=>{
  const result={reply:'已完成',local:false}
  const fail=async()=>assert.fail('不应查询')
  assert.equal(await reconnectChat(async()=>result,fail,immediately)(marker,signal),result)
  const controller=new AbortController()
  const run=reconnectChat(failed,fail,async()=>controller.abort())
  await assert.rejects(run(marker,controller.signal),{name:'AbortError'})
  let checks=0
  const stopped=reconnectChat(failed,async()=>{
    checks++
    return receipt({statusCode:RecoveryStatus.Stopped,reply:'待核实',progress:[]})
  },immediately)
  assert.deepEqual(await stopped(marker,signal),{reply:'待核实',local:false})
  assert.equal(checks,1)
})

test('无效状态、进度不一致和长期断线都不会重发原消息或返回未核实的回答',async()=>{
  for(const bad of [{status:404,body:''},receipt({...done,unexpected:1}),receipt({...done,progress:[detail]}),
    receipt({...done,statusCode:99}),receipt({...done,progress:[{...detail,index:7}]})]) {
    let checks=0
    const run=reconnectChat(async(_id,_s,emit)=>{emit?.(list);return failed()},async()=>{checks++;return bad},immediately)
    await assert.rejects(run(marker,signal),{message:interruptedChat})
    assert.equal(checks,1)
  }
  let attempts=0
  const run=reconnectChat(failed,async()=>{attempts++;return failed()},immediately)
  await assert.rejects(run(marker,signal),{message:interruptedChat})
  assert.equal(attempts,20)
})

test('工作区续取时限覆盖等待和网络请求，等待到期后不会继续查询',async()=>{
  let checks=0
  const waiting=reconnectChat(failed,async()=>{checks++;return receipt(ongoing)},undefined,10)
  await assert.rejects(waiting(marker,signal),{name:'AbortError'})
  assert.equal(checks,0)
  const reading=reconnectChat(failed,async(_path,_body,deadline)=>{
    checks++
    assert.ok(deadline)
    await new Promise<void>(resolve=>{
      const timer=setTimeout(resolve,500)
      deadline.addEventListener('abort',()=>{clearTimeout(timer);resolve()},{once:true})
    })
    return receipt(done)
  },immediately,20)
  await assert.rejects(reading(marker,signal),{name:'TimeoutError'})
  assert.equal(checks,1)
})

test('工作区仅展示序号、脱敏进度和最终答复，不向浏览器暴露内部票据',()=>{
  const ref={marker,eventId:'user-input',turn:1}
  const row=inlineReceipt(ref,done)
  assert.ok(isInlineReceipt(row))
  assert.equal(isInlineReceipt({...row,marker}),false)
  assert.equal(JSON.stringify(row).includes(marker),false)
  assert.match(row.text,/已恢复原任务.*查询个人偏好.*核对第 1 条偏好详情.*模拟回答/su)
  assert.equal(row.waiting,false)
  assert.equal(inlineReceipt(ref,ongoing).waiting,true)
})

test('只读回执严格绑定登录员工、授权版本、会话和消息，登出时丢弃已返回的结果',async()=>{
  const eventId='message',sessionId='original'
  const url=new URL('http://test.invalid/api/v1/agent-receipts?sessionId='+sessionId)
  const ref={marker,eventId,turn:1,inputHash:digest(sessionId,eventId,'问题')}
  let reads=0,active=true
  const user={employeeId:'1',version:2,valid:async()=>active}
  const detached=async()=>[ref]
  const receipt=async()=>{reads++;return done}
  const store:Pick<Store,'transaction'>={transaction:async(binding,run)=>run({
    async query(sql:string,[employee,version,requestMarker,event,hash]:[string,number,string,string,string]){
      assert.match(sql,/employee_id=\$1 AND auth_version=\$2 AND marker=\$3 AND event_key=\$4/u)
      assert.match(sql,/input_hash=\$5/u)
      assert.equal(employee,binding.employeeId)
      assert.equal(version,binding.version)
      return {rowCount:employee===user.employeeId && version===user.version && hash===ref.inputHash &&
        requestMarker===marker && event===digest('chat',sessionId,eventId)?1:0}
    },
  } as unknown as PoolClient)}
  assert.deepEqual(await originalReceipts(url,user,store,detached,receipt),[inlineReceipt(ref,done)])
  assert.deepEqual(await originalReceipts(url,{...user,employeeId:'2'},store,detached,receipt),[])
  assert.deepEqual(await originalReceipts(url,{...user,version:3},store,detached,receipt),[])
  assert.deepEqual(await originalReceipts(new URL('?sessionId=wrong',url),user,store,detached,receipt),[])
  assert.deepEqual(await originalReceipts(url,user,store,async()=>[{...ref,eventId:'changed'}],receipt),[])
  assert.deepEqual(await originalReceipts(url,user,store,async()=>[{...ref,inputHash:digest('changed')}],receipt),[])
  assert.equal(reads,1)
  await assert.rejects(originalReceipts(new URL(url.href+'&marker='+marker),user,store,detached,receipt),Rejected)
  await assert.rejects(originalReceipts(url,user,store,detached,async()=>{active=false;return done}),Rejected)
  await assert.rejects(originalReceipts(url,user,store,async()=>assert.fail('登录已失效'),receipt),Rejected)
})

test('正式交付的原答复可以脱离临时断点展示，撤销状态和其他员工不可复用，分页参数有界',async()=>{
  const url=new URL('http://test.invalid/api/v1/agent-receipts?sessionId=original&before=4')
  const user={employeeId:'1',version:2,valid:async()=>true}
  const item={marker,eventId:'message',turn:2,inputHash:digest('original','message','问题'),saved:done}
  const detached=async(sessionId:string,before?:number)=>{
    assert.equal(sessionId,'original')
    assert.equal(before,4)
    return [item]
  }
  let stage=40,reads=0
  const store:Pick<Store,'transaction'>={transaction:async(binding,run)=>run({
    async query(){return {rowCount:binding.employeeId===user.employeeId?1:0,rows:[{stage_code:stage}]}}
  } as unknown as PoolClient)}
  const receipt=async()=>{reads++;return undefined}
  assert.deepEqual(await originalReceipts(url,user,store,detached,receipt),[inlineReceipt(item,done)])
  assert.equal(reads,0)
  assert.deepEqual(await originalReceipts(url,{...user,employeeId:'2'},store,detached,receipt),[])
  stage=50
  assert.deepEqual(await originalReceipts(url,user,store,detached,receipt),[])
  assert.equal(reads,1)
  url.searchParams.set('before','-1')
  await assert.rejects(originalReceipts(url,user,store,detached,receipt),Rejected)
})
