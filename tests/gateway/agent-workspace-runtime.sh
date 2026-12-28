#!/bin/sh
# 以固定版本工作区镜像实测上游 Cordis 和 JSONL，在独立内存盘中模拟网关断流。
# 从仓库根目录执行 sh tests/gateway/agent-workspace-runtime.sh
set -eu
cd "$(dirname "$0")/../.."
docker run --pull never --rm --read-only --user 1000:1000 --security-opt no-new-privileges:true \
  --cap-drop ALL --network none --pids-limit 96 --memory=640m \
  --tmpfs /tmp:rw,noexec,nosuid,mode=1777,size=48m \
  --tmpfs /run/secrets:rw,noexec,nosuid,uid=1000,gid=1000,mode=0700,size=1m \
  --tmpfs /run/memory:rw,noexec,nosuid,uid=1000,gid=1000,mode=0700,size=1m \
  --tmpfs /run/relay:rw,noexec,nosuid,uid=1000,gid=1000,mode=0700,size=1m \
  --tmpfs /home/node/.dsh:rw,noexec,nosuid,uid=1000,gid=1000,mode=0700,size=8m \
  -v "$PWD/plugins/harness:/src/plugins/harness:ro" -v "$PWD/apps/pilot:/src/apps/pilot:ro" \
  -v "$PWD/packages/contracts:/src/packages/contracts:ro" -w /opt/dsh/apps/cli \
  -i dsh-enterprise-pilot-web:0.3.0 node --input-type=module <<'EOF'
import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import {createUserMessage, createAssistantMessage} from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import Projection from '@deepseek-ai/dsh-session-projection'
import {createLiveSession} from '@deepseek-ai/dsh-agent-loop-testkit'
import SqliteQuery from '/opt/dsh/packages/session-query/session-query-sqlite/lib/index.js'
import Storage from '/opt/dsh/packages/storage/storage/lib/index.js'
import * as StorageJson from '/opt/dsh/packages/storage/storage-json/lib/index.js'
import * as Domain from '/opt/dsh/packages/storage/storage-domain/lib/index.js'
import {messageIndex,startSourceBridge,workspaceReader} from '/src/plugins/harness/agent-source.ts'
import {openHistory,sourceHash} from '/src/plugins/harness/agent-history.ts'
import {bindMemory, ownerMessage} from '/src/plugins/harness/memory.ts'
import {setTimeout as delay} from 'node:timers/promises'
const ctxFactory=async()=>{
  const ctx=new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson,{root:'/tmp/kv'})
  await ctx.plugin(Domain,{backend:'json'})
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionData)
  await ctx.plugin(Jsonl,{root:'/tmp/logs'})
  await ctx.plugin(Projection)
  await ctx.plugin(SqliteQuery,{path:'/tmp/session.db',openAt:'never'})
  return ctx
}
const replies=[]
const received=[]
const sender=async(path,input)=>{
  replies.push([path,input.marker])
  return {status:200,body:JSON.stringify({code:200,data:null,message:'已处理'})}
}
const live=await ctxFactory()
const folder='/home/node/.dsh/enterprise-recovery'
const index=messageIndex(folder,workspaceReader(live.sessionQuery,live),ownerMessage,Date.now,sender)
bindMemory({
  on:live.on.bind(live),sessions:live.sessions,agents:{},tools:{register(){}},systemPrompt:{context(){}},
},index,async data=>received.push(data))
async function waitFor(test) {
  const stop=AbortSignal.timeout(3000)
  while(!test()) await delay(10,undefined,{signal:stop})
}
async function openTurn(id) {
  const session=await createLiveSession(live,{id,meta:{cwd:'/tmp'}})
  const msg=createUserMessage({source:{kind:'user',rpcId:'synthetic-rpc'},content:[{type:'text',text:'合成提问'}]})
  session.append('turn/start',{turn:1})
  session.append('step/start',{turn:1,step:1})
  const submitted=session.append('user/message',msg,{surfaceOp:'append'})
  await waitFor(()=>received.some(item=>item.sessionId===id))
  const {marker}=received.find(item=>item.sessionId===id)
  assert.equal(received.find(item=>item.sessionId===id).recoveryVersion,3)
  const expected={status:200,data:{sessionId:id,eventId:msg.id,text:'合成提问'}}
  assert.deepEqual(await index.source(marker,AbortSignal.timeout(3000)),expected)
  assert.deepEqual(await index.detached(id,AbortSignal.timeout(3000)),[])
  return {session,msg,submitted,marker,expected}
}
const ongoing=await openTurn('orphan')
const disposed=await openTurn('disposed')
const failed=await openTurn('interrupted-stream')
const cancelled=await openTurn('cancelled')
const completed=await openTurn('completed')
function end({session},reason,text) {
  if(text) {
    const message=createAssistantMessage({source:{provider:'mock',model:'mock'},content:[{type:'text',text}]})
    session.append('assistant/message',{turn:1,step:1,stream:[],message},{surfaceOp:'append'})
  }
  session.append('step/end',{turn:1,step:1})
  session.append('turn/end',{turn:1,reason})
}
end(disposed,{kind:'aborted',reason:{kind:'disposed'}})
end(failed,{kind:'completed'},'进度\n无法核实本轮对话结果，系统不会自动重发。')
end(cancelled,{kind:'aborted',reason:{kind:'user'}})
end(completed,{kind:'completed'},'模拟答复')
await waitFor(()=>replies.length===2)
assert.deepEqual(replies,[['/api/v1/agent/cancel',cancelled.marker],['/api/v1/agent/delivered',completed.marker]])
const follow=createUserMessage({source:{kind:'user',rpcId:'follow-up'},content:[{type:'text',text:'继续'}]})
completed.session.append('turn/start',{turn:2})
completed.session.append('step/start',{turn:2,step:1})
completed.session.append('user/message',follow,{surfaceOp:'append'})
await waitFor(()=>received.some(row=>row.eventId===follow.id))
const followMarker=received.find(row=>row.eventId===follow.id).marker
assert.deepEqual(await index.source(followMarker,AbortSignal.timeout(3000),completed.msg.id),completed.expected)
completed.session.append('step/end',{turn:2,step:1})
completed.session.append('turn/end',{turn:2,reason:{kind:'aborted',reason:{kind:'user'}}})
await waitFor(()=>replies.length===3)
console.log('上游实时会话、原消息落盘、回读、用户停止与明确交付均通过')
await live.fiber.dispose()
const cold=await ctxFactory()
const restored=messageIndex(folder,workspaceReader(cold.sessionQuery,cold),ownerMessage,Date.now,sender)
const signal=AbortSignal.timeout(3000)
for(const {session,msg,marker,expected,submitted} of [ongoing,disposed,failed,cancelled,completed]) {
  const event=await cold.sessionQuery.readEvent({sessionId:session.id,seq:submitted.seq,after:50},signal)
  assert.equal(event.target.type,'user/message')
  assert.equal(event.target.surfaceOp,'append')
  assert.equal(event.target.data.content[0].type,'text')
  if(session.id==='orphan') assert.equal(event.events.at(-1).data.reason.kind,'interrupted')
  if(session.id==='completed' || session.id==='cancelled'){
    assert.deepEqual(await restored.detached(session.id,signal),[])
    assert.equal((await restored.source(marker,signal)).status,404)
    continue
  }
  assert.deepEqual(await restored.source(marker,signal),expected)
  const rows=await restored.detached(session.id,signal)
  assert.equal(rows.length,1)
  assert.equal(rows[0].eventId,msg.id)
  assert.equal(rows[0].marker,marker)
  assert.equal(rows[0].turn,1)
}
await cold.fiber.dispose()
console.log('上游 JSONL 冷启动复核通过，区分异常退出、宿主销毁、断流、取消和已交付')

// 真正使用本机 OpenAI SSE 与私有套接字。只有网关和模型内容使用合成回执。
import {randomBytes} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createModelServer,resolveChat} from '/src/apps/pilot/model.ts'
import {reconnectChat} from '/src/apps/pilot/chat-reconnect.ts'
import {ChatStep,progressText} from '/src/packages/contracts/chat-progress.ts'
import {RecoveryStatus} from '/src/packages/contracts/agent-recovery.ts'
const token=randomBytes(32).toString('hex')
writeFileSync('/run/secrets/memory_token',token,{flag:'wx',mode:0o600})
const list={kindCode:ChatStep.MemoryList,count:1}
const detail={kindCode:ChatStep.MemoryDetail,index:1,found:true}
const envelope=data=>JSON.stringify({code:200,data,message:'已处理'})
// 无浏览器、无用户重发。按旧指针自动从网关取回结果，落盘后再发交付确认。
const tasks=[ongoing,disposed,failed]
const registrations=new Set(),delivered=new Set()
const handoff=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer '+token)
  let body=''
  for await(const chunk of req) body+=chunk
  const input=JSON.parse(body)
  const item=tasks.find(row=>row.marker===input.marker)
  assert.ok(item)
  const {marker,session,msg}=item
  const sessionId=session.id,eventId=msg.id
  if(req.url==='/api/v1/agent/recover') {
    assert.deepEqual(input,{marker,sessionId,eventId,inputHash:sourceHash(sessionId,eventId,'合成提问')})
    assert.ok(!registrations.has(marker))
    registrations.add(marker)
    return res.writeHead(200).end(envelope({statusCode:20,reply:'恢复答复 '+sessionId,progress:[list,detail]}))
  }
  assert.equal(req.url,'/api/v1/agent/delivered')
  assert.deepEqual(input,{marker})
  assert.ok(registrations.has(marker) && !delivered.has(marker))
  delivered.add(marker)
  res.writeHead(200).end(envelope(null))
})
handoff.listen('/run/memory/gateway.sock')
await once(handoff,'listening')
const worker=await ctxFactory()
const bridge=await startSourceBridge(workspaceReader(worker.sessionQuery,worker),ownerMessage,worker.storageDomain)
await waitFor(()=>delivered.size===tasks.length)
await bridge.close()
await handoff[Symbol.asyncDispose]()
await worker.fiber.dispose()
const reopened=await ctxFactory()
const history=await openHistory(reopened.storageDomain,token)
const afterExpiry=messageIndex(folder,workspaceReader(reopened.sessionQuery,reopened),ownerMessage,
  ()=>Date.now()+10*86400000,async()=>assert.fail('已交付任务不应再访问网关'),history)
await afterExpiry.tick()
for(const {session,msg,submitted} of tasks) {
  const records=await afterExpiry.detached(session.id,AbortSignal.timeout(3000))
  assert.equal(records.length,1)
  assert.equal(records[0].saved.reply,'恢复答复 '+session.id)
  assert.equal(records[0].eventId,msg.id)
  const window=await reopened.sessionQuery.readEvent({sessionId:session.id,seq:submitted.seq,after:50})
  assert.equal(window.events.some(e=>e.type==='turn/start'),false)
}
assert.deepEqual(await afterExpiry.detached(cancelled.session.id,AbortSignal.timeout(3000)),[])
await history.close()
await reopened.fiber.dispose()
console.log('工作区伴随存储通过无人值守恢复、跨进程重开和过期后原消息唯一展示，未创建新轮次')
const calls=[]
const fake=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer '+token)
  assert.equal(req.method,'POST')
  let body=''
  for await(const chunk of req) body+=chunk
  const {marker}=JSON.parse(body)
  assert.deepEqual(JSON.parse(body),{marker})
  calls.push([req.url,marker])
  if(req.url==='/api/v1/chat') {
    assert.equal(req.headers.accept,'text/event-stream')
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.write('data: '+envelope(list)+'\n\n')
    await delay(60)
    res.destroy()
  } else {
    assert.equal(req.url,'/api/v1/agent/recover')
    assert.equal(marker,completed.marker)
    const working=calls.length===2
    res.writeHead(200,{'Content-Type':'application/json'}).end(envelope({
      statusCode:working?RecoveryStatus.Working:RecoveryStatus.Completed,
      reply:working?'':'模拟答复',progress:[list,detail],
    }))
  }
})
const local=createModelServer(undefined,reconnectChat(resolveChat))
fake.listen('/run/memory/gateway.sock')
await once(fake,'listening')
local.listen(0,'127.0.0.1')
await once(local,'listening')
async function run(marker,signal) {
  const probe={type:'function',function:{name:'enterprise_probe'}}
  const request={
    stream:true,tools:[probe],
    messages:[
      {role:'user',content:'合成提问'},
      {role:'user',content:'<system-reminder>Current runtime context: none. PILOT_RULE_OK PILOT_MEMORY_'+marker+'</system-reminder>'},
      {role:'assistant',tool_calls:[{id:'probe',...probe}]},
      {role:'tool',tool_call_id:'probe',content:JSON.stringify({status:'PILOT_TOOL_OK',source:'user',imageCount:0})},
    ],
  }
  const res=await fetch('http://127.0.0.1:'+local.address().port+'/v1/chat/completions',{
    method:'POST',body:JSON.stringify(request),headers:{'Content-Type':'application/json'},signal,
  })
  assert.equal(res.status,200)
  return res
}
try {
  const res=await run(completed.marker,AbortSignal.timeout(3500))
  const raw=await res.text()
  assert.ok(raw.endsWith('data: [DONE]\n\n'))
  const content=raw.split('\n\n').filter(part=>part.startsWith('data: {'))
    .map(part=>JSON.parse(part.slice(6)).choices[0].delta.content??'').join('')
  assert.equal(content,'> '+progressText(list)+'  \n> '+progressText(detail)+'  \n> 共调用 2 次工具\n\n模拟答复')
  assert.deepEqual(calls,[['/api/v1/chat',completed.marker],['/api/v1/agent/recover',completed.marker],['/api/v1/agent/recover',completed.marker]])
  calls.length=0
  const controller=new AbortController()
  const stream=await run(cancelled.marker,AbortSignal.any([controller.signal,AbortSignal.timeout(2000)]))
  const first=await stream.body.getReader().read()
  assert.ok(!first.done)
  controller.abort()
  await delay(500)
  assert.deepEqual(calls,[['/api/v1/chat',cancelled.marker]])
  console.log('原模型协议断流后只续取原任务，进度各一次，宿主中止后不轮询、不用断线代替用户取消')
} finally {
  await local[Symbol.asyncDispose]()
  await fake[Symbol.asyncDispose]()
}
EOF
