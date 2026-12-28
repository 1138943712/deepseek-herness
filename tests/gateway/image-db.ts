/** 由 scripts/test-image-runtime.sh 在一次性内网、数据库和临时目录内执行。 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { find, image, publish } from '../../apps/gateway/assets.ts'
import { imagePromptVersion, optimizePrompt } from '../../apps/gateway/deepseek-image.ts'
import { visionTemplateVersion } from '../../apps/gateway/deepseek-vision.ts'
import type { GrsaiReceipt } from '../../apps/gateway/grsai.ts'
import { imageApi, registerImage } from '../../apps/gateway/image-api.ts'
import { existingImage, type ResultFile } from '../../apps/gateway/image-archive.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { claim, endFailure, schedule } from '../../apps/gateway/image-jobs.ts'
import { consumed, readPolicy, seal } from '../../apps/gateway/image-policy.ts'
import { resumeArchive, runNext } from '../../apps/gateway/image-runner.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { jobSnapshot } from '../../apps/gateway/monitor.ts'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { ImageInputType, ImageMode, ImageResult, ImageStage, ImageTemplate, imagePath, isImageTask,
  type ImageInput, type ImageRequest } from '../../packages/contracts/image.ts'
import { analyze } from '../../packages/contracts/memory-rules.ts'
import { checkChatSnapshot, checkChatTools } from './chat-tools-db.ts'
import { chatFailures } from './chat-failures-db.ts'
import { chatDeadlines } from './chat-deadlines-db.ts'

let stage = '检查隔离环境'
type Account = Awaited<ReturnType<typeof account>>
const policy = () => ({ mode: ImageMode.Mock })
const text = '生成一张白色水杯主图'
const reference = '保留杯身颜色和把手形状，换个背景生成一张主图'

function input(asset?: string): ImageInput {
  return {
    sessionId: randomUUID(), sourceMessageId: randomUUID(), outputIndex: 1,
    inputTypeCode: asset ? ImageInputType.Reference : ImageInputType.Text,
    instruction: asset ? reference : text, referenceAssetIds: asset ? [asset] : [],
  }
}
function receipt(id: string | null, status: GrsaiReceipt['status']): GrsaiReceipt {
  const done = status === 'succeeded'
  return { id, status, progress: done ? 100 : null, credits: done ? 123 : null, cost: null,
    url: done ? 'https://example.invalid/image/' + id : null }
}
async function png(background: string): Promise<ResultFile> {
  const width = 64, height = 64
  const bytes = await sharp({create: {width, height, channels: 3, background}}).png().toBuffer()
  return { bytes, width, height, sha256: sha256(bytes) }
}

// 仅测试需要的接口，不允许回退到外部模型。每个阶段分别统计副作用。
function provider(id: string, file: ResultFile) {
  const submitted: ImageRequest[] = [], queried: string[] = [], downloaded: string[] = []
  const script = {
    submit: async (): Promise<GrsaiReceipt> => receipt(id, 'running'),
    query: async (): Promise<GrsaiReceipt> => receipt(id, 'succeeded'),
    download: async (): Promise<ResultFile> => file,
  }
  const mock = {
    async submit(request: ImageRequest) { submitted.push(request); return script.submit() },
    async query(order: string) { queried.push(order); return script.query() },
    async download(url: string) { downloaded.push(url); return script.download() },
  }
  return {id, file, submitted, queried, downloaded, script, mock}
}
type Provider = ReturnType<typeof provider>

async function account(store: Store, preference: string) {
  const current = await store.current()
  assert.ok(current)
  const binding = current
  const root = await mkdtemp('/tmp/image-owner-')
  const empty = await jobSnapshot(store)
  assert.equal(empty.tasks,0)
  assert.equal(empty.oldestPendingMs,null)
  assert.equal(empty.finishedP95Ms,null)
  const memoryRef = await store.transaction(binding, async db => {
    const {rows} = await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND " +
      "current_user='pilot_app' AND current_database()='pilot' AND NOT EXISTS (SELECT 1 FROM app.image_task) " +
      'AND NOT EXISTS (SELECT 1 FROM app.asset) AND NOT EXISTS (SELECT 1 FROM app.memory_event) AS guarded')
    assert.deepEqual(rows, [{guarded:true}])
    const event = {sessionKey: digest('seed'), eventKey: digest('seed','memory')}
    const memory = memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.equal(await memory.claim(event),true)
    const {candidates} = analyze(preference)
    assert.equal(candidates.length,1)
    return memory.learn(event,candidates[0])
  })
  async function source(request: ImageInput) {
    await store.transaction(binding,async db=>{
      const memory = memoryStore(db,binding.employeeId,randomUUID())
      await memory.claim({sessionKey:digest('chat',request.sessionId),
        eventKey:digest('chat',request.sessionId,request.sourceMessageId)})
    })
  }
  async function register(request: ImageInput) {
    await source(request)
    return store.transaction(binding,db=>registerImage(db,binding,request,policy(),true))
  }
  async function seedAsset(assetId: string, file: ResultFile) {
    const asset = {assetId,publicId:randomUUID(),byteSize:file.bytes.length,
      width:file.width,height:file.height,sha256:file.sha256}
    await publish(root,asset,file.bytes,async()=>{})
    await store.transaction(binding,db=>db.query(
      'INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,width,height,byte_size) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [binding.employeeId,assetId,asset.publicId,asset.sha256,asset.width,asset.height,asset.byteSize]))
  }
  async function ledger(task: string) {
    const {rows} = await store.transaction(binding,db=>db.query(
      'SELECT t.stage_code AS stage,t.result_code AS result,t.output_asset_id AS asset,t.next_at IS NULL AS paused,' +
      ' a.provider_task_id AS original,a.memory_refs AS refs,a.cost,a.batch_id,a.usage_data AS usage,' +
      ' (SELECT count(*)::int FROM app.image_evidence e WHERE e.employee_id=t.employee_id AND e.attempt_id=a.attempt_id) AS receipts ' +
      'FROM app.image_task t LEFT JOIN app.image_attempt a USING(employee_id,task_id) WHERE t.employee_id=$1 AND t.task_id=$2',
      [binding.employeeId,task]))
    assert.equal(rows.length,1)
    return rows[0]
  }
  async function due(task: string, expire = false) {
    const {rowCount} = await store.transaction(binding,db=>db.query(
      "UPDATE app.image_task SET next_at=clock_timestamp(),lease_until=CASE WHEN $3 AND execution_id IS NOT NULL THEN clock_timestamp()-interval '1 second' " +
      'ELSE lease_until END WHERE employee_id=$1 AND task_id=$2 AND stage_code<>50',
      [binding.employeeId,task,expire]))
    assert.equal(rowCount,1)
  }
  return {store,binding,root,memoryRef,register,source,seedAsset,ledger,due}
}

function step(a: Account, service: Provider, store = a.store, version?: string) {
  return runNext(store,{root:a.root,policy:()=>({...policy(),reference:version}),mock:service.mock})
}
async function success(a: Account, id: string, service: Provider) {
  const row = await a.ledger(id)
  assert.equal(row.stage, ImageStage.Finished)
  assert.equal(row.result, ImageResult.Success)
  assert.equal(row.original,service.id)
  assert.equal(row.receipts,1)
  assert.equal(row.cost,null)
  assert.deepEqual(row.usage,{credits:123})
  assert.equal(row.batch_id,null)
  assert.deepEqual(row.refs,[a.memoryRef])
  assert.equal(service.submitted.length,1)
  assert.ok(service.queried.length && service.queried.every(order=>order===service.id))
  const asset = await a.store.transaction(a.binding,db=>find(db,a.binding.employeeId,'asset_id',row.asset))
  assert.deepEqual(await image(a.root,asset,'download'),service.file.bytes)
  assert.deepEqual(await existingImage(a.root,id),asset)
  return asset
}

// 仅进程内回环。用实际 JSON 请求检查本人原事件、HTTP 与业务码、只读找回与越权。
async function serve(a: Pick<Account,'store'>) {
  let wakes = 0
  const api = imageApi(a.store,()=>{wakes++})
  const server = createServer((req,res)=>{
    const url = new URL(req.url??'/', 'http://localhost')
    api.handle(req,res,url).catch(()=>res.destroy())
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address = server.address()
  assert.ok(address && typeof address==='object')
  const {port} = address
  async function call(suffix: string, status: number, expected: number, post?: ImageInput) {
    const response = await fetch('http://127.0.0.1:'+port+imagePath+suffix, {
      method:post?'POST':'GET', headers:{'Content-Type':'application/json'},
      body:post?JSON.stringify(post):undefined, signal:AbortSignal.timeout(5000),
    })
    assert.equal(response.status,status)
    assert.ok(response.headers.get('X-Request-Id'))
    const body: unknown = await response.json()
    assert.ok(body && typeof body==='object' && 'code' in body && 'data' in body && 'message' in body)
    assert.deepEqual(Object.keys(body).sort(),['code','data','message'])
    assert.equal(body.code,expected)
    assert.ok(typeof body.message==='string' && body.message.length)
    if(expected!==200) assert.equal(body.data,null)
    return body.data
  }
  return {api,call,wakes:()=>wakes,close:()=>server.close()}
}

async function failedOptimization(a:Account) {
  stage='优化失败时仅登记 DeepSeek 用量，不提交生图'
  const req=input()
  const {task}=await a.register(req)
  const service=provider('no-submit',await png('#dddddd'))
  const options={root:a.root,policy,mock:service.mock,chatKey:'fixture-only',
    optimize:async()=>({inputTokens:17,outputTokens:5})}
  assert.equal(await runNext(a.store,options),true)
  assert.equal(await runNext(a.store,options),false)
  assert.equal(service.submitted.length,0)
  assert.equal((await a.ledger(task.taskId)).result,ImageResult.Failed)
  const usage=await a.store.transaction(a.binding,db=>db.query(
    'SELECT status_code,input_tokens,output_tokens FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2',
    [a.binding.employeeId,digest('image-prompt',digest('chat',req.sessionId,req.sourceMessageId))]))
  assert.deepEqual(usage.rows,[{status_code:30,input_tokens:17,output_tokens:5}])
}
async function textFlow(a: Account, b: Account) {
  stage = 'J01 拒绝无本人事件的写入、同键并发、异参冲突、查回原任务'
  const request = input()
  await a.source(request)
  const endpoint = await serve(a)
  let id: string
  try {
    const {api,call} = endpoint
    api.authorize(a.binding,request.sessionId,request.sourceMessageId,'帮我润色“生成一张白色水杯主图”这句提示词')
    await call('',403,Reason.Forbidden,request)
    api.authorize(a.binding,request.sessionId,request.sourceMessageId,request.instruction)
    const created = await call('',202,200,request)
    assert.ok(isImageTask(created))
    id = created.taskId
    assert.equal(created.stageCode,ImageStage.Registered)
    const lookup = '/lookup?'+new URLSearchParams({
      sessionId:request.sessionId,sourceMessageId:request.sourceMessageId,outputIndex:'1'})
    assert.deepEqual(await call(lookup,200,200),created)
    assert.deepEqual(await call('',200,200,request),created)
    await call('',409,Reason.Conflict,{...request,instruction:'生成一张蓝色水杯主图'})
    assert.equal(endpoint.wakes(),1)
    const other = await serve(b)
    try {
      await other.call('/'+id,404,Reason.NotFound)
      await other.call(lookup,404,Reason.NotFound)
      await other.call('?cursor='+id,404,Reason.NotFound)
    } finally {other.close()}
  } finally {endpoint.close()}
  const mock = provider('original-a',await png('#dddddd'))
  stage = 'J01 一次发送期间另一执行者不能领取，模拟重放不可升级'
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  mock.script.submit = async()=>{entered.resolve(); await release.promise; return receipt(mock.id,'running')}
  let optimized=0
  const sent = runNext(a.store,{root:a.root,policy,mock:mock.mock,chatKey:'fixture-only',
    optimize:async(key,plan)=>{
      optimized++
      assert.match(plan.request.prompt,/浅灰背景/u)
      assert.doesNotMatch(plan.request.prompt,/暖白/u)
      return optimizePrompt(key,plan,async()=>Response.json({
        usage:{prompt_tokens:20,completion_tokens:10},
        choices:[{finish_reason:'stop',message:{role:'assistant',content:'{"detail":"杯身轮廓清晰。"}'}}],
      }))
    }})
  try {
    await Promise.race([entered.promise,sent.then(()=>assert.fail('没有进入提交'))])
    assert.equal(await step(a,mock),false)
    // 保持首进程在发包阶段，独立 Node 进程重放同一业务键并争取执行权。
    await promisify(execFile)(process.execPath,[process.argv[1],'--isolated','--contender',
      request.sessionId,request.sourceMessageId,id],{timeout:10000})
    const replay = await a.store.transaction(a.binding,db=>registerImage(db,a.binding,request,{mode:ImageMode.Live},false))
    assert.equal(replay.created,false)
    assert.equal(replay.task.executionModeCode,ImageMode.Mock)
    assert.equal(replay.task.taskId,id)
  } finally { release.resolve(); await sent }
  assert.equal(mock.submitted.length,1)
  assert.equal(optimized,1)
  assert.match(mock.submitted[0].prompt,/杯身轮廓清晰。$/u)
  const event=digest('image-prompt',digest('chat',request.sessionId,request.sourceMessageId))
  const usage=await a.store.transaction(a.binding,db=>db.query(
    'SELECT template_version,status_code,input_tokens,output_tokens FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2',
    [a.binding.employeeId,event]))
  assert.deepEqual(usage.rows,[{template_version:imagePromptVersion,status_code:20,input_tokens:20,output_tokens:10}])
  assert.equal((await b.store.transaction(b.binding,db=>db.query('SELECT 1 FROM app.chat_usage'))).rowCount,0)
  assert.match(mock.submitted[0].prompt,/浅灰背景/u)
  assert.doesNotMatch(mock.submitted[0].prompt,/暖白/u)
  await a.store.transaction(a.binding,async db=>{
    await db.query('UPDATE app.image_task SET progress=37 WHERE employee_id=$1 AND task_id=$2',
      [a.binding.employeeId,id])
    assert.deepEqual(await endpoint.api.statusForChat(db,a.binding,digest('chat',request.sessionId),id),
      {status:'模拟生图 · 生成中',progress:37})
  })
  stage = 'J02 查单异常不能重画，恢复只查原单'
  mock.script.query = async()=>{throw new Error('模拟查询超时')}
  await a.due(id)
  await step(a,mock)
  const pending = await serve(a)
  try {
    const current = await pending.call('/'+id,200,200)
    assert.ok(isImageTask(current) && current.resultCode===ImageResult.Unknown && current.isReconciling)
    assert.equal(current.assetId,null)
    assert.deepEqual(await a.store.transaction(a.binding,db=>
      pending.api.statusForChat(db,a.binding,digest('chat',request.sessionId),id)),
    {status:'模拟生图 · 正在核对原任务',reason:'结果尚未确认，请勿重复生成'})
  } finally {pending.close()}
  mock.script.query = async()=>receipt(null,'unknown')
  await a.due(id)
  await step(a,mock)
  assert.equal((await a.ledger(id)).stage,ImageStage.Checking)
  mock.script.query = async()=>receipt(mock.id,'succeeded')
  await a.due(id)
  await step(a,mock)
  const asset = await success(a,id,mock)
  assert.deepEqual(mock.queried,[mock.id,mock.id,mock.id])
  assert.equal(mock.downloaded.length,1)
  await assert.rejects(b.store.transaction(b.binding,db=>find(db,b.binding.employeeId,'public_id',asset.publicId)),
    {code:Reason.NotFound})
  assert.equal((await a.register(request)).task.assetId,asset.assetId)
  return mock.id
}

async function referenceFlow(a: Account,b: Account) {
  stage = 'S04 参考素材同号隔离、越权拒绝、同业务键换图冲突'
  const selected = await png('#0078ac')
  await a.seedAsset('812',await png('#badabc'))
  await b.seedAsset('812',await png('#099abc'))
  await b.seedAsset('8412',selected)
  const request = input('8412')
  await assert.rejects(a.register(request),{code:Reason.NotFound})
  const registered = await Promise.all([b.register(request),b.register(request)])
  assert.equal(registered.filter(x=>x.created).length,1)
  const id = registered[0].task.taskId
  assert.equal(registered[1].task.taskId,id)
  await assert.rejects(b.register({...request,referenceAssetIds:['812']}),{code:Reason.Conflict})
  const mock = provider('original-b',await png('#fcf9f2'))
  let inspections=0
  await runNext(b.store,{root:b.root,policy:()=>({...policy(),reference:selected.sha256}),mock:mock.mock,
    analyze:async(_key,bytes)=>{
      inspections++
      assert.deepEqual(bytes,selected.bytes)
      return {description:'原图主体呈蓝色。',inputTokens:182,outputTokens:7}
    },
    chatKey:'fixture-only',optimize:async()=>assert.fail('局部换背景不应调用扩写模型')})
  assert.equal(inspections,1)
  assert.deepEqual(mock.submitted[0].reference,selected.bytes)
  assert.match(mock.submitted[0].prompt,/原图主体呈蓝色。.*保留杯身颜色和把手形状/u)
  const vision=digest('image-vision',digest('chat',request.sessionId,request.sourceMessageId))
  const observation=(owner:Account)=>owner.store.transaction(owner.binding,db=>db.query(
    'SELECT template_version,status_code,input_tokens,output_tokens FROM app.chat_usage WHERE event_key=$1',[vision]))
  assert.deepEqual((await observation(b)).rows,[{template_version:visionTemplateVersion,status_code:20,input_tokens:182,output_tokens:7}])
  assert.deepEqual((await observation(a)).rows,[])
  const event=digest('image-prompt',digest('chat',request.sessionId,request.sourceMessageId))
  assert.equal((await b.store.transaction(b.binding,db=>db.query('SELECT 1 FROM app.chat_usage WHERE event_key=$1',[event]))).rowCount,0)
  assert.match(mock.submitted[0].prompt,/暖白背景/u)
  assert.doesNotMatch(mock.submitted[0].prompt,/浅灰/u)
  stage = 'J03 下载失败仅补归档，损坏文件不入库'
  mock.script.download = async()=>{throw Error('合成下载中断')}
  await b.due(id)
  await step(b,mock)
  assert.equal((await b.ledger(id)).stage,ImageStage.Archiving)
  const api = imageApi(b.store,()=>assert.fail('查状态不得唤醒生图'))
  const status = () => b.store.transaction(b.binding,db=>
    api.statusForChat(db,b.binding,digest('chat',request.sessionId),id))
  assert.deepEqual(await status(),{status:'模拟生图 · 成品归档中',reason:'图片已生成，正在保存成品'})
  assert.equal(await existingImage(b.root,id),undefined)
  mock.script.download = async()=>({...mock.file,bytes:Buffer.alloc(6)})
  await b.due(id)
  await step(b,mock)
  assert.equal((await b.ledger(id)).asset,null)
  assert.equal(await existingImage(b.root,id),undefined)
  mock.script.download = async()=>mock.file
  const recovery={root:b.root,policy,mock:mock.mock}
  assert.equal(await resumeArchive(b.store,id,recovery),false)
  await b.store.transaction(b.binding,db=>db.query(
    'UPDATE app.image_task SET archive_count=6,next_at=NULL WHERE employee_id=$1 AND task_id=$2',
    [b.binding.employeeId,id]))
  assert.deepEqual(await status(),{status:'模拟生图 · 归档暂停',reason:'图片已生成，下载中断，等待补归档'})
  assert.equal(await resumeArchive(a.store,id,recovery),false)
  assert.equal(await runNext(b.store,recovery),false)
  mock.script.download=async()=>{throw Error('合成原单仍然中断')}
  const auto={...recovery,immediateMockRecovery:true}
  for(let i=1;i<=3;i++) {
    assert.equal(await runNext(b.store,auto),true)
    const state=await b.store.transaction(b.binding,db=>db.query(
      'SELECT stage_code,archive_recovery_count FROM app.image_task WHERE employee_id=$1 AND task_id=$2',
      [b.binding.employeeId,id]))
    assert.deepEqual(state.rows,[{stage_code:40,archive_recovery_count:i}])
    assert.equal(mock.submitted.length,1)
  }
  assert.equal(await runNext(b.store,auto),false)
  mock.script.download=async()=>mock.file
  const attempts=await Promise.all([resumeArchive(b.store,id,recovery),resumeArchive(b.store,id,recovery)])
  assert.equal(attempts.filter(Boolean).length,1)
  assert.equal(await resumeArchive(b.store,id,recovery),false)
  assert.equal(mock.submitted.length,1)
  const asset = await success(b,id,mock)
  assert.deepEqual(await status(),{status:'模拟生图 · 已生成并归档'})
  assert.equal(mock.downloaded.length,6)
  await assert.rejects(a.store.transaction(a.binding,db=>find(db,a.binding.employeeId,'asset_id',asset.assetId)),
    {code:Reason.NotFound})
  stage = '普通对话经网关连续查询本人图片'
  await checkChatTools(b,a,request.sessionId)
  stage = '查询失败、取消和重复请求'
  await chatFailures(b.store,b.binding,request.sessionId)

  stage = '识图结果不明时只结转识图用量，重放不建单、不重复识图'
  const invalid=input('8412')
  const failed=(await b.register(invalid)).task.taskId
  const failedService=provider('vision-failed',await png('#ffffff'))
  const options={root:b.root,policy,mock:failedService.mock,chatKey:'fixture-only',
    analyze:async()=>{ inspections++; return {inputTokens:157,outputTokens:null} }}
  assert.ok(await runNext(b.store,options))
  assert.equal((await b.ledger(failed)).result,ImageResult.Failed)
  const key=digest('image-vision',digest('chat',invalid.sessionId,invalid.sourceMessageId))
  const usage=await b.store.transaction(b.binding,db=>db.query(
    'SELECT status_code,input_tokens,output_tokens FROM app.chat_usage WHERE event_key=$1',[key]))
  assert.deepEqual(usage.rows,[{status_code:30,input_tokens:157,output_tokens:null}])
  assert.equal((await b.register(invalid)).created,false)
  assert.equal(await runNext(b.store,options),false)
  assert.equal(inspections,2)
  assert.equal(failedService.submitted.length,0)
}

async function lateReceipt(a: Account) {
  stage = 'J02a 领取期满后接管，前执行者仅能追加证据'
  const id = (await a.register(input())).task.taskId
  const mock = provider('late-receipt',await png('#dafefe'))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  mock.script.submit = async()=>{entered.resolve(); await release.promise; return receipt(mock.id,'running')}
  const first = step(a,mock)
  try {
    await Promise.race([entered.promise,first.then(()=>assert.fail('未进入原始发送'))])
    await a.due(id,true)
    await step(a,mock)
    const before = await a.ledger(id)
    assert.equal(before.stage,ImageStage.Checking)
    assert.equal(before.result,ImageResult.Unknown)
    assert.equal(before.paused,true)
    assert.equal(before.receipts,0)
    assert.equal(await step(a,mock),false)
  } finally { release.resolve(); await first }
  const late = await a.ledger(id)
  assert.equal(late.receipts,1)
  assert.equal(late.original,null)
  assert.equal(late.result,ImageResult.Unknown)
  assert.equal(mock.queried.length,0)
  // 没有人工改写下次时间，靠迟到回执唤醒。
  assert.equal(await step(a,mock),true)
  if((await a.ledger(id)).stage===ImageStage.Checking) {
    await a.due(id)
    await step(a,mock)
  }
  await success(a,id,mock)
}

async function receiptWhileLocked(a: Account) {
  stage = 'J02a 接管者锁定原尝试期间到达的回执仍可唤醒任务'
  const id = (await a.register(input())).task.taskId
  const mock = provider('blocked-receipt',await png('#bdcbdf'))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  mock.script.submit = async()=>{entered.resolve(); await release.promise; return receipt(mock.id,'running')}
  const first = step(a,mock)
  try {
    await Promise.race([entered.promise,first.then(()=>assert.fail('未进入原始发送'))])
    await a.due(id,true)
    const next = await claim(a.store)
    assert.ok(next && next.task_id===id)
    // 复现核对进程已锁尝试、旧进程随后收到回执的交错。无需依赖网络或固定睡眠时间。
    await a.store.reconcile(async db=>{
      await db.query('SELECT attempt_id FROM app.image_attempt WHERE employee_id=$1 AND task_id=$2 FOR UPDATE',
        [a.binding.employeeId,id])
      release.resolve()
      let waiting = false
      for(let i=0;i<100;i++) {
        await db.query('SELECT pg_stat_clear_snapshot()')
        const {rows} = await db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity '+
          'WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting')
        if(rows[0].waiting) {waiting=true;break}
        await sleep(10)
      }
      assert.ok(waiting)
      await schedule(db,next,30,true,null,next.progress)
    })
  } finally {release.resolve();await first}
  assert.equal((await a.ledger(id)).receipts,1)
  assert.equal(await step(a,mock),true)
  await success(a,id,mock)
}

async function unknownAndConflict(a:Account,b:Account,original:string) {
  stage = 'J02 无回执不得重发'
  const missing = (await a.register(input())).task.taskId
  const lost = provider('unused',await png('#dedede'))
  lost.script.submit = async()=>receipt(null,'unknown')
  await step(a,lost)
  assert.equal((await a.ledger(missing)).result,ImageResult.Unknown)
  assert.equal(await step(a,lost),false)
  assert.equal(lost.submitted.length,1)
  assert.equal(lost.queried.length,0)
  stage = 'J02b 同一服务商账号回执撞号只能暂停，不可跨员工交付'
  const id = (await b.register(input())).task.taskId
  const collision = provider(original,await png('#101010'))
  await step(b,collision)
  const row = await b.ledger(id)
  assert.equal(row.original,null)
  assert.equal(row.asset,null)
  assert.equal(row.result,ImageResult.Unknown)
  assert.equal(row.paused,true)
  assert.equal(await step(b,collision),false)
  assert.equal(collision.submitted.length,1)
  assert.equal(collision.queried.length,0)
  assert.equal(collision.downloaded.length,0)
}

async function recovery(a: Account) {
  stage = 'J03 私有文件完成后回滚登记事务'
  const id = (await a.register(input())).task.taskId
  const mock = provider('recover',await png('#ffcd78'))
  await step(a,mock)
  await a.due(id)
  const failure = Error('合成素材登记事务回滚')
  let rolledBack = false
  const failOnce: Store = {...a.store, reconcile: run=>a.store.reconcile(async(db,who,active)=>{
    const result = await run(db,who,active)
    if(!rolledBack) {
      const check = await db.query('SELECT 1 FROM app.image_task WHERE employee_id=$1 AND task_id=$2 AND result_code=10',
        [who.employeeId,id])
      if(check.rowCount===1) {
        rolledBack = true
        throw failure
      }
    }
    return result
  })}
  try {await step(a,mock,failOnce)} catch(e) {if(e!==failure) throw e}
  assert.ok(rolledBack)
  const archived = await existingImage(a.root,id)
  assert.ok(archived)
  assert.equal((await a.ledger(id)).asset,null)
  assert.equal((await a.ledger(id)).stage,ImageStage.Archiving)
  assert.equal(mock.downloaded.length,1)
  stage = 'J03 新进程只补素材登记，不重新下载'
  await a.due(id,true)
  await promisify(execFile)(process.execPath,[process.argv[1],'--isolated','--recover',a.root],{timeout:10000})
  const confirmed = await success(a,id,mock)
  assert.equal(mock.downloaded.length,1)
  assert.deepEqual(confirmed,archived)
  const files = await readdir(a.root)
  assert.equal(files.filter(name=>name===archived.publicId+'.png').length,1)
  assert.ok(files.every(name=>name.endsWith('.png')))
}

async function restore(root:string) {
  assert.match(root,/^\/tmp\/image-owner-[A-Za-z0-9]+$/)
  const store = createStore(BindingSlot.A)
  try {
    const binding = await store.current()
    assert.ok(binding)
    const check = await store.transaction(binding,db=>db.query(
      "SELECT current_setting('pilot.image_runtime_test',true)='isolated' AS guarded"))
    assert.deepEqual(check.rows,[{guarded:true}])
    const service = provider('unexpected',await png('#aaaaaa'))
    assert.ok(await runNext(store,{root,policy,mock:service.mock}))
    assert.equal(service.submitted.length + service.queried.length + service.downloaded.length,0)
  } finally {await store.close()}
}

async function changedAccount(a: Account) {
  stage = 'J02b 账号或节点变更时禁止继续查单'
  for(const [owner,node] of [['other','offline'],['mock','other']]) {
    const id = (await a.register(input())).task.taskId
    const execution = randomUUID(), attempt = randomUUID()
    const order = 'other-'+attempt
    await a.store.transaction(a.binding,async db=>{
      await db.query("UPDATE app.image_task SET execution_id=$3,lease_until=clock_timestamp()+interval '1 minute' " +
        'WHERE employee_id=$1 AND task_id=$2',[a.binding.employeeId,id,execution])
      const result = await db.query('SELECT app.reserve_image($1,$2,$3,$4,$5,$6,$7) AS code',
        [id,execution,attempt,owner,node,sha256('mock'),'[]'])
      assert.equal(result.rows[0].code,200)
      await db.query('INSERT INTO app.image_evidence(employee_id,attempt_id,provider_task_id,receipt_digest) ' +
        'VALUES ($1,$2,$3,$4)',[a.binding.employeeId,attempt,order,sha256(JSON.stringify([attempt,order]))])
    })
    const service = provider(order,await png('#ccddcc'))
    await a.due(id,true)
    await step(a,service)
    const row = await a.ledger(id)
    assert.equal(row.result,ImageResult.Unknown)
    assert.equal(row.paused,true)
    assert.equal(row.original,null)
    assert.equal(service.submitted.length+service.queried.length+service.downloaded.length,0)
  }
}

// 外部测试脚本在预占事务提交后停用账号。应用进程不接触管理员账号，仍只能走自己的授权事务。
const scenario = (event:string) => ({...input(),sessionId:'test-shutdown',sourceMessageId:event})
const byEvent = (request:ImageInput) => '/lookup?'+new URLSearchParams({
  sessionId:request.sessionId,sourceMessageId:request.sourceMessageId,outputIndex:'1',
})

async function disableBeforeSending(a: Account,b: Account) {
  stage = 'S05 B 的第一笔已发，第二笔排队'
  const sent = (await b.register(scenario('sent'))).task.taskId
  const saved = provider('preserved-b',await png('#afddee'))
  await step(b,saved)
  assert.equal((await b.ledger(sent)).original,saved.id)
  const queued = (await b.register(scenario('queued'))).task.taskId
  const claimed = await claim(b.store)
  assert.equal(claimed?.task_id,sent)
  assert.equal((await claim(b.store))?.task_id,queued)
  await b.due(sent,true)
  stage = 'S05a 提交权登记后、模拟发送前撤权'
  const request = {...input(),sessionId:'test-shutdown',sourceMessageId:'cutoff'}
  await a.register(request)
  const mock = provider('never',await png('#faccfe'))
  let disabled = false
  const race: Store = {...a.store, transaction:async(binding,run)=>{
    const result = await a.store.transaction(binding,run)
    for(let i=0;i<150;i++) {
      if(!await a.store.current()) { disabled=true; break }
      await sleep(25)
    }
    return result
  }}
  await step(a,mock,race)
  assert.ok(disabled)
  assert.equal(mock.submitted.length+mock.queried.length+mock.downloaded.length,0)
  stage = 'S05 停用后只保全已发原单，排队任务冻结'
  assert.equal(await b.store.current(),undefined)
  await assert.rejects(b.ledger(queued),{code:Reason.Unauthenticated})
  const denied = await serve(b)
  try {await denied.call('/'+sent,401,Reason.Unauthenticated)} finally {denied.close()}
  assert.equal(await step(b,saved),true)
  assert.equal(await step(b,saved),false)
  assert.equal(saved.submitted.length,1)
  assert.deepEqual(saved.queried,[saved.id])
  assert.equal(saved.downloaded.length,1)
  const file = await existingImage(b.root,sent)
  assert.equal(file?.sha256,saved.file.sha256)
  await assert.rejects(b.ledger(sent),{code:Reason.Unauthenticated})
}

// 真实退出独立工作进程，断点在预占提交后、首次发包前。父进程只接管原单。
async function stopAfterReservation(store:Store) {
  const mock = provider('unexpected',await png('#aaaaaa'))
  const interrupted: Store = {...store,transaction:async (who,run)=>{
    await store.transaction(who,run)
    process.exit(71)
  }}
  await runNext(interrupted,{root:'/tmp',policy,mock:mock.mock})
  assert.fail('工作进程未到预期中断点')
}

async function interruption(a:Account) {
  stage = 'J02 预占完成即退出，取得租约后只核对'
  const request = scenario('terminated')
  const id = (await a.register(request)).task.taskId
  await assert.rejects(promisify(execFile)(process.execPath,[process.argv[1],'--isolated','--interrupt'],
    {timeout:10000}),{code:71})
  assert.equal((await a.ledger(id)).stage,ImageStage.Submitting)
  await a.due(id,true)
  const mock = provider('unexpected',await png('#aaaaaa'))
  assert.ok(await step(a,mock))
  assert.equal(await step(a,mock),false)
  const check = await serve(a)
  try {
    const task = await check.call(byEvent(request),200,200)
    assert.ok(isImageTask(task) && task.taskId===id && task.resultCode===ImageResult.Unknown)
    assert.equal(task.isReconciling,false)
    assert.deepEqual(await check.call('',200,200,request),task)
    assert.equal(check.wakes(),0)
  } finally {check.close()}
  assert.equal(mock.submitted.length+mock.queried.length+mock.downloaded.length,0)
}

async function checkIsolated(store:Store) {
  const who = await store.current()
  assert.ok(who)
  await store.transaction(who,async db=>{
    const check = await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND "+
      "current_user='pilot_app' AND current_database()='pilot' AS guarded")
    assert.deepEqual(check.rows,[{guarded:true}])
  })
  return who
}

async function checkReenabled(store:Store) {
  stage = 'S05a 新进程、重新授权、冻结重放和原单保全'
  const who = await checkIsolated(store)
  assert.ok(who.version>1)
  await assert.rejects(store.transaction({...who,version:1},db=>db.query('SELECT 1')),
    {code:Reason.Unauthenticated})
  const endpoint = await serve({store})
  const mock = provider('after-enable',await png('#aaaaff'))
  const root = await mkdtemp('/tmp/image-after-')
  try {
    const request = scenario('queued')
    const old = await endpoint.call(byEvent(request),200,200)
    assert.ok(isImageTask(old) && old.stageCode===ImageStage.Registered && old.frozenAt)
    await store.transaction(who, async db=>{
      const session = digest('chat',request.sessionId)
      assert.deepEqual(await endpoint.api.recentForChat(db,who,session),[])
      assert.equal(await endpoint.api.statusForChat(db,who,session,old.taskId),undefined)
    })
    assert.deepEqual(await endpoint.call('/'+old.taskId,200,200),old)
    assert.deepEqual(await endpoint.call('',200,200,request),old)
    assert.equal(endpoint.wakes(),0)
    const sent = await endpoint.call(byEvent(scenario('sent')),200,200)
    assert.ok(isImageTask(sent) && sent.resultCode===ImageResult.Success && sent.assetId)
    const {assetId} = sent
    const asset = await store.transaction(who,db=>find(db,who.employeeId,'asset_id',assetId))
    assert.equal(asset.sha256,(await png('#afddee')).sha256)
    assert.equal(await runNext(store,{root,policy,mock:mock.mock}),false)
    assert.equal(mock.submitted.length,0)
    const fresh = scenario('fresh')
    await store.transaction(who,db=>memoryStore(db,who.employeeId,randomUUID()).claim({
      sessionKey:digest('chat',fresh.sessionId),eventKey:digest('chat',fresh.sessionId,fresh.sourceMessageId),
    }))
    endpoint.api.authorize(who,fresh.sessionId,fresh.sourceMessageId,fresh.instruction)
    const task = await endpoint.call('',202,200,fresh)
    assert.ok(isImageTask(task) && task.taskId!==old.taskId && task.frozenAt===null)
    assert.equal(endpoint.wakes(),1)
    assert.ok(await runNext(store,{root,policy,mock:mock.mock}))
    assert.ok(await runNext(store,{root,policy,mock:mock.mock}))
    assert.equal(mock.submitted.length,1)
    assert.deepEqual(await endpoint.call(byEvent(request),200,200),old)
    const current = await endpoint.call('/'+task.taskId,200,200)
    assert.ok(isImageTask(current) && current.resultCode===ImageResult.Success)
  } finally {endpoint.close()}
  console.info('PASS S05/S05a 失效凭据拒绝、停用后保全、重启后冻结标记一致、新消息仅发一次')
}

// 用测试名额和合成配置走实际的预占与限额逻辑。所有容器仅有内部网络，额外拦截 HTTPS 并核对零请求。
async function quota(store:Store,phase:string) {
  const who = await checkIsolated(store)
  const employee = who.employeeId
  const useReference = employee==='102'
  const file = await png('#0078ac')
  const settings = {mode:ImageMode.Live,key:'test-only',reference:file.sha256}
  const trial = (event:string) => ({...input(useReference?'8412':undefined),sessionId:'quota',sourceMessageId:event})
  const register = (event:string) => store.transaction(who,db=>registerImage(db,who,trial(event),settings,true))
  const attempts = async () => (await store.transaction(who,db=>db.query(
    'SELECT count(*)::int AS n FROM app.image_attempt WHERE employee_id=$1 AND batch_id IS NOT NULL',[employee]))).rows[0].n
  const check = async () => (await store.transaction(who,db=>db.query('SELECT app.check_image_quota() AS code'))).rows[0].code
  assert.equal(await attempts(),0)
  assert.equal(await check(),200)
  if(phase==='--queue') {
    stage = 'J04a 两笔均通过预检，尚未取得提交权'
    assert.equal(consumed(employee),false)
    for(const event of ['first','second']) {
      const req = trial(event)
      await store.transaction(who,db=>memoryStore(db,employee,randomUUID()).claim({
        sessionKey:digest('chat',req.sessionId),eventKey:digest('chat',req.sessionId,req.sourceMessageId),
      }))
      assert.ok((await register(event)).created)
    }
    return
  }
  const root = await mkdtemp('/tmp/test-quota-')
  if(useReference) {
    const asset = await store.transaction(who,db=>find(db,employee,'asset_id','8412'))
    assert.equal(asset.sha256,file.sha256)
    await publish(root,asset,file.bytes,async()=>{})
  }
  const client = provider('never',file)
  const execute = () => runNext(store,{root,policy:()=>settings,mock:client.mock})
  const restored = phase==='--restored'
  if(!restored) {
    stage = 'J04a 第一笔取得最后名额，模拟提交失败后名额不退回'
    assert.equal(consumed(employee),false)
    const job = await claim(store)
    assert.ok(job && job.event_key===digest('chat','quota','first'))
    const attempt = randomUUID()
    const summary = sha256('synthetic-quota')
    await store.transaction(who,async db=>{
      const response = await db.query('SELECT app.reserve_image($1,$2,$3,$4,$5,$6,$7) AS code',
        [job.task_id,job.execution_id,attempt,'mock','offline',summary,'[]'])
      assert.equal(response.rows[0].code,200)
    })
    await seal(employee,job.task_id,job.event_key,attempt,summary)
    await store.transaction(who,db=>endFailure(db,job,Reason.Unavailable))
    assert.equal(await check(),Reason.OverLimit)
    assert.equal((await register('first')).created,false)
  }
  stage = restored?'J04 旧快照中的排队任务和新请求都不能重用库外名额':'J04a 后到的排队任务应可查回 42940'
  assert.ok(consumed(employee))
  await assert.rejects(register('fresh'),{code:Reason.OverLimit})
  await assert.rejects(seal(employee,randomUUID(),'different',randomUUID(),sha256('new')),{code:'EEXIST'})
  const api = await serve({store})
  try {
    for(const event of restored?['first','second']:['second']) {
      assert.equal(await execute(),true)
      const task = await api.call(byEvent(trial(event)),200,200)
      assert.ok(isImageTask(task) && task.stageCode===ImageStage.Finished && task.resultCode===ImageResult.Failed)
      assert.equal(task.failureCode,Reason.OverLimit)
      assert.deepEqual(await store.transaction(who,db=>
        api.api.statusForChat(db,who,digest('chat','quota'),task.taskId)),
      {status:'真实生图 · 失败',reason:'员工日月上限或验收名额不足'})
      assert.deepEqual(await api.call('/'+task.taskId,200,200),task)
      assert.deepEqual(await api.call('',200,200,trial(event)),task)
      assert.equal(api.wakes(),0)
    }
  } finally {api.close()}
  assert.equal(await execute(),false)
  assert.equal(client.submitted.length+client.queried.length+client.downloaded.length,0)
  assert.equal(await attempts(),restored?0:1)
  stage = '恢复前后按员工隔离的任务监控汇总'
  const stats = await jobSnapshot(store)
  assert.equal(stats.scope,'累计')
  assert.equal(stats.frozen,useReference?1:0)
  assert.equal(stats.failed,useReference?3:4) // B 含一笔视觉识别失败，A 含一笔优化失败，都未发单
  assert.ok(stats.succeeded>0 && stats.unknown>0)
  assert.equal(stats.tasks,stats.succeeded+stats.failed+stats.pending+stats.frozen)
  assert.equal(stats.pending,stats.unknown)
  assert.ok(Number.isFinite(stats.finishedP95Ms) && stats.finishedP95Ms>=0)
  assert.equal(stats.archivePaused,0)
}

// 在所有恢复断言完成后建立同号夹具，避免影响预占或撤权演练的队列顺序。
async function chatImageIsolation(first: Store, second: Store) {
  stage = 'S04a 只读工具按账号、授权版本和会话隔离，限定最近两张'
  const shared = randomUUID()
  const sessionId = randomUUID()
  const session = digest('chat',sessionId)
  async function seed(store: Store) {
    const who = await checkIsolated(store)
    const own = await store.transaction(who,async db=>{
      await db.query(`INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,
        fingerprint,model_id,execution_mode_code,input_type_code,request_text,stage_code)
        VALUES ($1,$2,$3,$4,$5,$6,'gpt-image-2.6',10,10,$7,10)`,
      [who.employeeId,shared,who.version,session,digest('shared'),digest('test'),'不可外发的模拟指令'])
      return (await registerImage(db,who,{...input(),sessionId},policy(),true)).task.taskId
    })
    return {store,who,own}
  }
  const a = await seed(first), b = await seed(second)
  const job = await claim(first)
  assert.equal(job?.task_id,shared)
  assert.ok(job)
  await first.transaction(a.who,db=>endFailure(db,job,Reason.InvalidAsset))
  const queued = '模拟生图 · 已登记，等待提交'
  for (const owner of [a,b]) {
    const {store,who,own} = owner
    const other = owner === a ? b : a
    const api = imageApi(store,()=>assert.fail('只读工具不得触发新任务'))
    const detail = owner === a ? {status:'模拟生图 · 失败',reason:'素材格式或尺寸不符合要求'} : {status:queued}
    await store.transaction(who,async db=>{
      assert.deepEqual(await api.recentForChat(db,who,session),[
        {taskId:own,simulated:true,failed:false,status:queued},
        {taskId:shared,simulated:true,failed:owner===a,status:detail.status},
      ])
      assert.equal(await api.statusForChat(db,who,session,other.own),undefined)
      assert.equal(await api.statusForChat(db,who,digest('other'),own),undefined)
      assert.deepEqual(await api.recentForChat(db,who,digest('other')),[])
    })
    await checkChatSnapshot({store,binding:who},sessionId,text,detail,()=>store.transaction(who,async db=>{
      const latest = await registerImage(db,who,{...input(),sessionId},policy(),true)
      assert.deepEqual(await api.recentForChat(db,who,session),[
        {taskId:latest.task.taskId,simulated:true,failed:false,status:queued},
        {taskId:own,simulated:true,failed:false,status:queued},
      ])
      assert.deepEqual(await api.statusForChat(db,who,session,shared),detail)
    }))
  }
  console.info('PASS 双账号同号隔离，模拟模型按列表查失败原因或直接回答，新任务插入后仍命中原第二条')
}

async function quotaDrill(first:Store,second:Store,phase:string) {
  const config = readPolicy()
  assert.ok(config.mode===ImageMode.Mock && !config.key)
  const forbidden = mock.method(https,'request',()=>{throw Error('禁止外部请求')})
  syncBuiltinESMExports()
  try {
    await quota(first,phase)
    await quota(second,phase)
    if(phase==='--restored') await chatImageIsolation(first,second)
    assert.equal(forbidden.mock.callCount(),0)
  } finally {
    forbidden.mock.restore()
    syncBuiltinESMExports()
  }
  if(phase==='--reserve') console.info('PASS J04a 各占一次，失败不退，后续查询 HTTP 200、业务码 200、任务失败码 42940')
  if(phase==='--restored') console.info('PASS J04 已从旧快照恢复，双账号库内名额显示可用，独立卷拦截旧单与新单，零外发')
}

// 只在一次性断网库运行，真实配置不挂载，拦截 HTTPS 入口模拟无回执，不允许发出任何网络包。
async function selfService(stores: Store[]) {
  const config=readPolicy()
  assert.ok(config.mode===ImageMode.Mock && !config.key)
  const intercepted=mock.method(https,'request',()=>{throw Error('合成断线')})
  syncBuiltinESMExports()
  try {
    for(const store of stores) {
      const binding=await checkIsolated(store)
      const employee=binding.employeeId
      assert.ok(consumed(employee))
      const file=await png('#0078ac')
      const root=await mkdtemp('/tmp/test-self-')
      const bytes=await png(employee==='101'?'#ffffff':'#0078ac')
      const opts={root,policy:()=>({mode:ImageMode.Live,key:'test-only',selfService:true}),mock:provider('never',file).mock,
        analyze:async(_key:string,selected:Buffer)=>{
          assert.deepEqual(selected,bytes.bytes)
          return {description:employee==='101'?'主体为白色。':'主体为蓝色。',inputTokens:182,outputTokens:7}
        },
        chatKey:'fixture-only',optimize:async()=>({detail:'主体边缘清晰，光线自然柔和。',inputTokens:20,outputTokens:10})}
      const privateId=employee==='101'?'9111':'9222'
      const own={assetId:privateId,publicId:randomUUID(),byteSize:bytes.bytes.length,
        width:bytes.width,height:bytes.height,sha256:bytes.sha256}
      await publish(root,own,bytes.bytes,async()=>{})
      await store.transaction(binding,db=>db.query(
        'INSERT INTO app.asset(employee_id,asset_id,public_id,sha256,width,height,byte_size) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [employee,privateId,own.publicId,own.sha256,own.width,own.height,own.byteSize]))
      const register=(req:ImageInput,verified=true)=>store.transaction(binding,db=>registerImage(db,binding,req,opts.policy(),verified))
      await assert.rejects(register(input(),false),{code:Reason.Forbidden})
      await assert.rejects(register(input(employee==='101'?'9222':'9111')),{code:Reason.NotFound})
      const requests=[
        {req:{...input(),instruction:'生成一张红色雨伞商品图'},template:ImageTemplate.Product},
        {req:{...input(privateId),instruction:'用这张图生成一张商品图'},template:ImageTemplate.Product},
        {req:{...input(),instruction:employee==='101'?'给我生成一个兔子的图':'帮我画一只橘猫'},template:ImageTemplate.General},
      ]
      for(const {req,template} of requests) {
        stage='自助生图 '+employee+' 输入方式 '+req.inputTypeCode
        await store.transaction(binding,db=>memoryStore(db,employee,randomUUID()).claim({
          sessionKey:digest('chat',req.sessionId),eventKey:digest('chat',req.sessionId,req.sourceMessageId)}))
        const original=await register(req)
        assert.ok(original.created)
        assert.equal((await register(req)).created,false)
        const calls=intercepted.mock.callCount()
        assert.ok(await runNext(store,opts))
        assert.equal(intercepted.mock.callCount(),calls+1)
        assert.equal(String(intercepted.mock.calls[calls].arguments[0]),'https://grsaiapi.com/v1/api/generate')
        const attempts=await store.transaction(binding,db=>db.query(
          'SELECT template_version FROM app.image_attempt WHERE employee_id=$1 AND task_id=$2',
          [employee,original.task.taskId]))
        assert.deepEqual(attempts.rows,[{template_version:template}])
        const current=await register(req)
        assert.equal(current.created,false)
        assert.equal(current.task.taskId,original.task.taskId)
        assert.equal(current.task.resultCode,ImageResult.Unknown)
        assert.ok((await readdir('/opt/image-ledger')).includes('self-'+original.task.taskId))
        assert.equal(await runNext(store,opts),false)
        assert.equal(intercepted.mock.callCount(),calls+1)
      }
    }
    assert.equal(intercepted.mock.callCount(),6)
    console.log('PASS 两人各提交商品图、本人参考图和通用文生图，拦截 6 次生成请求，模板版本一致，断线与旧消息不重发，实际外发 0 次')
  } finally {
    intercepted.mock.restore()
    syncBuiltinESMExports()
  }
}

async function main() {
  if(!process.argv.includes('--isolated')) throw Error('仅允许在专用隔离库运行')
  if(process.argv[3]==='--recover') return restore(process.argv[4])
  const first = createStore(BindingSlot.A), second = createStore(BindingSlot.B)
  try {
    if (process.argv[3] === '--chat-deadlines') {
      stage = '隔离双账号对话超时与过期登记'
      return await chatDeadlines(first, await checkIsolated(first), second, await checkIsolated(second))
    }
    if(process.argv[3]==='--self') return await selfService([first,second])
    if(process.argv[3]==='--contender') {
      stage = 'J01 第二进程只能查回同一任务，不得再次领取'
      const who = await checkIsolated(first)
      const request = {...input(),sessionId:process.argv[4],sourceMessageId:process.argv[5]}
      const original = await first.transaction(who,db=>registerImage(db,who,request,policy(),true))
      assert.equal(original.created,false)
      assert.equal(original.task.taskId,process.argv[6])
      assert.equal(original.task.stageCode,ImageStage.Submitting)
      assert.equal(await claim(first),undefined)
      return
    }
    if(process.argv[3]==='--interrupt') {
      await checkIsolated(first)
      return await stopAfterReservation(first)
    }
    if(process.argv[3]==='--reenabled') return await checkReenabled(second)
    if(['--queue','--reserve','--restored'].includes(process.argv[3])) {
      return await quotaDrill(first,second,process.argv[3])
    }
    const a = await account(first,'以后水杯主图都用浅灰背景')
    const b = await account(second,'以后水杯主图都用暖白背景')
    const original = await textFlow(a,b)
    await referenceFlow(a,b)
    await failedOptimization(a)
    await lateReceipt(a)
    await receiptWhileLocked(a)
    await recovery(a)
    await unknownAndConflict(a,b,original)
    await changedAccount(a)
    await interruption(a)
    await disableBeforeSending(a,b)
  } finally {
    await Promise.all([first.close(),second.close()])
  }
  console.info('PASS 模拟接口与执行器，双账号文生图和参考图、并发幂等、失联与迟到回执、原单冲突、下载失败与补登记。')
}

if(import.meta.main) main().catch((error: unknown)=>{
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  const location = error instanceof Error ? error.stack?.match(/(?:image-[a-z]+|chat-[a-z-]+|store)\.ts:\d+/g) : []
  console.error('未通过',stage,code,location)
  process.exitCode = 1
})
