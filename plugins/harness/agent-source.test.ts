import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as next } from 'node:timers/promises'
import { finalMessage, messageIndex, sourceServer, userCancelled, type MessageReader } from './agent-source.ts'
import { interruptedChat } from '../../packages/contracts/chat-progress.ts'
import { detachedPath, sourcePath } from '../../packages/contracts/agent-source.ts'
import { bindMemory, ownerMessage } from './memory.ts'
import { historyTable } from './agent-history.ts'
import { RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'
import { digest } from '../../apps/gateway/memory-store.ts'

const sessionId='fixture/session', eventId='user-8', text='仅此一次的合成提问'
const turn=3, seq=8, marker=randomUUID()
const position={sessionId,eventId,marker,turn,seq}
const verified={marker,eventId,turn,inputHash:digest(sessionId,eventId,text)}
const signal=new AbortController().signal
const input={id:eventId,role:'user',source:{kind:'user',rpcId:'synthetic'},content:[{type:'text',text}]}
const target={type:'user/message',seq,surfaceOp:'append',data:input}
const answer={message:{role:'assistant',content:[{type:'text',text:'模拟回答'}]}}
const cancel={turn,reason:{kind:'aborted',reason:{kind:'user'}}}
const end={turn,reason:{kind:'completed'}}
type Window=Awaited<ReturnType<MessageReader['readEvent']>>

function fixture(t:TestContext) {
  const folder=mkdtempSync(join(tmpdir(),'pilot-source-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  let now=1800000000000
  let replaced=false
  let online=true
  const calls:string[]=[]
  const events:Window={session:{id:sessionId},inheritedEventCount:0,target,events:[target]}
  const reader:MessageReader={
    async readEvent(input){
      assert.deepEqual(input,{sessionId,seq,after:50})
      return events
    },
    async traceEvent(input) {
      assert.deepEqual(input,{sessionId,seq})
      return replaced?{replacedBy:seq+3}:{}
    },
  }
  const open=()=>messageIndex(folder,reader,ownerMessage,()=>now,async(path,body)=>{
    calls.push(path)
    assert.deepEqual(body,{marker})
    if(!online) throw Error('离线')
    return {status:200,body:JSON.stringify({code:200,data:null,message:'已处理'})}
  })
  const index=open()
  index.begin(position)
  return {folder,open,index,events,calls,reader,replace:()=>replaced=true,offline:()=>online=false,
    expire:()=>now+=8*86400000}
}

test('重启后以原始会话、事件、序号精确回读，本地只保留坐标，正常活动流不重复显示',async t=>{
  const {folder,open,index,expire}=fixture(t)
  const path=join(folder,marker)
  assert.equal(readFileSync(path,'utf8').includes(text),false)
  assert.equal(statSync(path).mode&0o077,0)
  assert.deepEqual(await index.source(marker,signal),{status:200,data:{sessionId,eventId,text}})
  assert.deepEqual(await index.detached(sessionId,signal),[])
  assert.throws(()=>index.begin(position),/不可用/u)
  const cold=open()
  assert.deepEqual(await cold.detached('other',signal),[])
  assert.deepEqual(await cold.detached(sessionId,signal),[verified])
  assert.equal((await cold.source(randomUUID(),signal)).status,404)
  expire()
  assert.equal((await cold.source(marker,signal)).status,410)
  cold.sweep()
  assert.deepEqual(readdirSync(folder),[])
})

test('本人的消息被替换、撤销、继承，或夹带附件、其他账号和子代理身份时不可恢复',async t=>{
  const {events,open,replace,reader}=fixture(t)
  const index=open()
  const gone=async()=>assert.deepEqual(await index.source(marker,signal),{status:410,data:null})
  for(const data of [{...input,id:'另一条'}, {...input,source:{...input.source,principal:'b'}},
    {...input,content:[...input.content,{type:'file'}]}, {...input,source:{kind:'reminder'}}]) {
    events.target={...target,data}
    await gone()
  }
  events.target=target
  events.session={id:'other'}
  await gone()
  events.session={id:sessionId,origin:'subagent'}
  await gone()
  events.session={id:sessionId}
  events.inheritedEventCount=seq+1
  await gone()
  events.inheritedEventCount=0
  for(const event of [{...target,seq:seq-1},{...target,surfaceOp:'replace'},{...target,sourceEventSeqs:[1]}]) {
    events.target=event
    await gone()
  }
  events.target=target
  assert.equal((await index.source(marker,signal)).status,200)
  replace()
  await gone()
  reader.readEvent=async()=>{throw Object.assign(Error(),{code:'SESSION_QUERY_EVENT_NOT_FOUND'})}
  await gone()
  reader.readEvent=async()=>{throw Error('临时不可用')}
  await assert.rejects(index.source(marker,signal),/临时不可用/u)
})

test('用户停止与网络中断分别处理，取消回执丢失也不会恢复执行，落盘前不确认交付',async t=>{
  const {index,calls,open,offline}=fixture(t)
  assert.equal(userCancelled(cancel),true)
  assert.equal(userCancelled({turn,reason:{kind:'aborted',reason:{kind:'disposed'}}}),false)
  assert.equal(finalMessage(answer),true)
  assert.equal(finalMessage({...answer,interrupted:true}),false)
  assert.equal(finalMessage({message:{role:'assistant',content:[{type:'tool'}]}}),false)
  assert.equal(finalMessage({message:{role:'assistant',content:[{type:'text',text:'正在查询'},{type:'tool-call'}]}}),false)
  assert.equal(finalMessage({message:{role:'assistant',content:[{type:'text',text:'已有进度\n'+interruptedChat}]}}),false)
  await index.finish(marker,false,async()=>false)
  assert.deepEqual(calls,[])
  assert.deepEqual(await index.detached(sessionId,signal),[verified])
  offline()
  await assert.rejects(index.finish(marker,true,async()=>assert.fail('取消不依赖交付')),/离线/u)
  assert.deepEqual(calls,['/api/v1/agent/cancel'])
  assert.equal((await open().source(marker,signal)).status,410)
  assert.deepEqual(await open().detached(sessionId,signal),[])
})

test('仅确认宿主已经落盘的答复，重复结束事件不重复交付',async t=>{
  const {index,calls,open}=fixture(t)
  await index.finish(marker,false,async()=>{assert.deepEqual(calls,[]);return true})
  await index.finish(marker,false,async()=>true)
  assert.deepEqual(calls,['/api/v1/agent/delivered'])
  assert.equal((await open().source(marker,signal)).status,404)
})

test('冷启动复核轮次结束事件，不重复展示已交付的回答，不把断线认成取消',async t=>{
  const {open,events}=fixture(t)
  const index=open()
  function check(data:unknown) {
    events.events=[target,{type:'assistant/message',seq:seq+1,data:answer},{type:'turn/end',seq:seq+2,data}]
    return index.source(marker,signal)
  }
  assert.equal((await check(cancel)).status,410)
  assert.equal((await check(end)).status,410)
  assert.equal((await check({turn,reason:{kind:'aborted',reason:{kind:'disposed'}}})).status,200)
  events.events[1].data={message:{role:'assistant',content:[{type:'text',text:interruptedChat}]}}
  events.events[2].data=end
  assert.equal((await index.source(marker,signal)).status,200)
  events.events[1]={...target,seq:seq+1,data:{...input,id:'new-user-message'}}
  assert.equal((await index.source(marker,signal)).status,410)
})

test('插件在原消息落盘后才登记任务，在最终答复落盘后才确认交付，销毁工作区不当作用户取消',async()=>{
  const session={id:sessionId,header:{}}
  const actions:string[]=[]
  type Listener=(s:typeof session,e:Window['target'])=>void
  let emit!:Listener
  let pending!:ReturnType<typeof Promise.withResolvers<boolean>>
  const ctx={
    on(name:string,handler:Listener){if(name==='session/event') emit=handler},
    sessions:{flush:()=>pending.promise},
    tools:{register(){}},agents:{},systemPrompt:{context(){}},
  } as unknown as Parameters<typeof bindMemory>[0]
  bindMemory(ctx,{
    begin(data){
      assert.equal(data.sessionId,sessionId)
      assert.equal(data.eventId,eventId)
      assert.equal(data.seq,seq)
      actions.push('begin')
    },
    async finish(_marker,cancelled,flushed){
      if(cancelled) actions.push('cancel')
      else if(await flushed()) actions.push('delivered')
    },
  },async()=>{actions.push('register')})
  async function begin() {
    actions.length=0
    pending=Promise.withResolvers<boolean>()
    emit(session,{type:'turn/start',seq:seq-1,data:{turn}})
    emit(session,target)
    await next()
    assert.deepEqual(actions,[])
    pending.resolve(true)
    await next()
    assert.deepEqual(actions,['begin','register'])
    actions.length=0
  }
  await begin()
  pending=Promise.withResolvers<boolean>()
  emit(session,{type:'assistant/message',seq:seq+1,data:answer})
  emit(session,{type:'turn/end',seq:seq+2,data:end})
  await next()
  assert.deepEqual(actions,[])
  pending.resolve(true)
  await next()
  assert.deepEqual(actions,['delivered'])
  await begin()
  emit(session,{type:'turn/end',seq:seq+1,data:{turn,reason:{kind:'aborted',reason:{kind:'disposed'}}}})
  await next()
  assert.deepEqual(actions,[])
  await begin()
  emit(session,{type:'turn/end',seq:seq+1,data:cancel})
  await next()
  assert.deepEqual(actions,['cancel'])
})

test('工作区回读接口拒绝错误实例凭据、额外字段及错误标识，原问题不出现在展示列表',async t=>{
  const {open}=fixture(t)
  const token=randomUUID()
  const server=sourceServer(open(),token)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server[Symbol.asyncDispose]())
  const address=server.address()
  assert.ok(address && typeof address!=='string')
  const {port}=address
  async function get(path:string,payload:object,credential=token) {
    const res=await fetch('http://127.0.0.1:'+port+path,{method:'POST',
      headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},body:JSON.stringify(payload)})
    assert.equal(res.headers.get('cache-control'),'no-store')
    const data=await res.json() as {code:number,data:unknown,message:string}
    assert.deepEqual(Object.keys(data).sort(),['code','data','message'])
    return {status:res.status,data:data.data}
  }
  assert.deepEqual(await get(sourcePath,{marker},randomUUID()),{status:403,data:null})
  assert.deepEqual(await get(sourcePath,{marker,sessionId}),{status:400,data:null})
  assert.deepEqual(await get(sourcePath,{marker,priorEventId:''}),{status:400,data:null})
  assert.deepEqual(await get(sourcePath,{marker,priorEventId:'prior',sessionId}),{status:400,data:null})
  assert.deepEqual(await get(sourcePath,{marker:'../x'}),{status:400,data:null})
  assert.deepEqual(await get(sourcePath,{marker}),{status:200,data:{sessionId,eventId,text}})
  assert.deepEqual(await get(detachedPath,{sessionId}),{status:200,data:[verified]})
  assert.deepEqual(await get(detachedPath,{sessionId,before:turn}),{status:200,data:[]})
  assert.deepEqual(await get(detachedPath,{sessionId,before:-1}),{status:400,data:null})
  assert.deepEqual(await get(detachedPath,{sessionId:'other'}),{status:200,data:[]})
})

const saved={statusCode:RecoveryStatus.Completed,reply:'仅写一次的合成答复',progress:[]}
const ok=(data:unknown)=>({status:200,body:JSON.stringify({code:200,data,message:'成功'})})
function historyFixture() {
  type Value=Parameters<Parameters<typeof historyTable>[0]['put']>[1]
  const rows=new Map<string,Value>()
  let writes=0,fail=false
  const table={
    entries:()=>rows.entries(),get:(key:string)=>rows.get(key),
    async put(key:string,item:Value) {if(fail) throw Error('模拟存储故障');writes++;rows.set(key,item)},
    async delete(key:string) {return rows.delete(key)},
  }
  const open=(token='synthetic')=>historyTable(table,token)
  return {open,rows,writes:()=>writes,fail:(enabled:boolean)=>{fail=enabled}}
}

test('无人打开网页时自动保存回执，丢失确认后重启仅补交确认，指针过期后仍能按原消息取回',async t=>{
  const {reader,folder,events,replace}=fixture(t)
  const history=historyFixture()
  const calls:string[]=[]
  let offline=true
  let now=1800000000000
  const boot=()=>messageIndex(folder,reader,ownerMessage,()=>now,async(path,body)=>{
    calls.push(path)
    if(path==='/api/v1/agent/recover') {
      assert.deepEqual(body,{marker,eventId,sessionId,inputHash:verified.inputHash})
      return ok(saved)
    }
    assert.equal(path,'/api/v1/agent/delivered')
    assert.equal(history.writes(),1)
    if(offline) throw Error('回执丢失')
    return ok(null)
  },history.open())
  const first=boot()
  await Promise.all([first.tick(),first.tick()])
  assert.equal(history.writes(),1)
  assert.doesNotMatch(JSON.stringify([...history.rows]),/合成提问|合成答复/u)
  offline=false
  const second=boot()
  await second.tick()
  assert.deepEqual(calls,['/api/v1/agent/recover','/api/v1/agent/delivered','/api/v1/agent/delivered'])
  assert.deepEqual(readdirSync(folder),[])
  now+=10*86400000
  const cold=boot()
  assert.deepEqual(await cold.detached(sessionId,signal),[{...verified,saved}])
  assert.deepEqual(await cold.detached(sessionId,signal,turn),[])
  assert.deepEqual(await cold.detached('other',signal),[])
  assert.throws(()=>history.open('different').read({...verified,sessionId,seq}))
  events.target={...target,data:{...input,content:[{type:'text',text:'已编辑'}]}}
  assert.deepEqual(await cold.detached(sessionId,signal),[])
  events.target=target
  replace()
  assert.deepEqual(await cold.detached(sessionId,signal),[])
  reader.readEvent=async()=>{throw Object.assign(Error(),{code:'SESSION_QUERY_SESSION_NOT_FOUND'})}
  assert.deepEqual(await cold.detached(sessionId,signal),[])
})

test('存储失败、原消息变化、取消和结果待核实均不能确认交付或重发对话',async t=>{
  const {reader,folder,replace}=fixture(t)
  const history=historyFixture()
  const paths:string[]=[]
  const boot=(action:'failed'|'changed'|'stopped')=>messageIndex(folder,reader,ownerMessage,()=>1800000000000,async path=>{
    paths.push(path)
    if(action==='changed') replace()
    return ok(action==='stopped'?{...saved,statusCode:RecoveryStatus.Stopped}:saved)
  },history.open())
  history.fail(true)
  await boot('failed').tick()
  history.fail(false)
  await boot('stopped').tick()
  await boot('changed').tick()
  assert.equal(history.writes(),0)
  assert.deepEqual(paths,Array(3).fill('/api/v1/agent/recover'))
})

test('历史写入期间撤销或改写原消息，不留下答复，也不发送交付确认',async t=>{
  const {reader,folder,replace}=fixture(t)
  const history=historyFixture(),archive=history.open()
  const paths:string[]=[]
  const worker=messageIndex(folder,reader,ownerMessage,()=>1800000000000,async path=>{
    paths.push(path)
    return ok(saved)
  },{...archive,async put(key,data){await archive.put(key,data);replace()}})
  await worker.tick()
  assert.equal(history.writes(),1)
  assert.equal(history.rows.size,0)
  assert.deepEqual(paths,['/api/v1/agent/recover'])
})

test('历史已写入而交付确认尚未开始时断电，重启遇到过期来源会清除暂存答复',async t=>{
  const {reader,folder}=fixture(t)
  const history=historyFixture(), archive=history.open(), paths:string[]=[]
  const boot=(restarted:boolean)=>messageIndex(folder,reader,ownerMessage,()=>1800000000000,async path=>{
    paths.push(path)
    return ok(restarted?{...saved,statusCode:RecoveryStatus.Stopped,reply:'原消息已变化'}:saved)
  },{...archive,async put(key,data){
    await archive.put(key,data)
    if(!restarted) throw Error('模拟答复落盘后断电')
  }})
  await boot(false).tick()
  assert.equal(history.rows.size,1)
  await boot(true).tick()
  assert.equal(history.rows.size,0)
  assert.deepEqual(paths,Array(2).fill('/api/v1/agent/recover'))
})

test('取消早于网关登记或传输失败，跨重启重试直到确认，不在后台领取答案',async t=>{
  const {reader,folder}=fixture(t)
  const paths:string[]=[]
  const history=historyFixture()
  const boot=()=>messageIndex(folder,reader,ownerMessage,()=>1800000000000,async path=>{
    paths.push(path)
    if(paths.length===1) return {status:404,body:''}
    if(paths.length===2) throw Error('离线')
    return ok(null)
  },history.open())
  await boot().finish(marker,true,async()=>false)
  assert.equal((await boot().source(marker,signal)).status,410)
  await boot().tick()
  await boot().tick()
  await boot().tick()
  assert.equal(history.writes(),0)
  assert.deepEqual(paths,Array(3).fill('/api/v1/agent/cancel'))
  assert.deepEqual(readdirSync(folder),[])
})

test('当前活动轮次可按原消息标识读本人上一轮纯文本，拒绝改写、附件、继承、他人、取消及未来轮次',async t=>{
  const {reader,index}=fixture(t)
  const priorEventId='earlier'
  const user={...target,seq:1,data:{...input,id:priorEventId}}
  const recorded:Window['target'][]=Array.from({length:seq+1},(_,i)=>({seq:i,type:'step/start',data:{}}))
  recorded[0]={type:'turn/start',seq:0,data:{turn:2}}
  recorded[1]=user
  recorded[2]={type:'turn/end',seq:2,data:{turn:2,reason:{kind:'completed'}}}
  recorded[seq-1]={type:'turn/start',seq:seq-1,data:{turn}}
  recorded[seq]=target
  let inheritedEventCount=0
  reader.readLog=async()=>({session:{id:sessionId},inheritedEventCount,events:recorded})
  reader.traceEvent=async()=>({})
  const earlier=()=>index.source(marker,signal,priorEventId)
  assert.deepEqual(await earlier(),{status:200,data:{sessionId,eventId:priorEventId,text}})
  assert.equal((await index.source(marker,signal,eventId)).status,410)
  assert.equal((await index.source(marker,signal,'unknown')).status,410)
  for(const data of [{...user.data,source:{...input.source,principal:'other'}},
    {...user.data,content:[...input.content,{type:'file'}]}, {...user.data,source:{kind:'reminder'}}]) {
    recorded[1]={...user,data}
    assert.equal((await earlier()).status,410)
  }
  recorded[1]={...user,sourceEventSeqs:[0]}
  assert.equal((await earlier()).status,410)
  recorded[1]=user
  inheritedEventCount=2
  assert.equal((await earlier()).status,410)
  inheritedEventCount=0
  recorded[2].data={...cancel,turn:2}
  assert.equal((await earlier()).status,410)
  recorded[2].data=end
  reader.traceEvent=async({seq})=>seq===1?{replacedBy:3}:{}
  assert.equal((await earlier()).status,410)
  assert.equal((await index.source(marker,signal)).status,200)
})
