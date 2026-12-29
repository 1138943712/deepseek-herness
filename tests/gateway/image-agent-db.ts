/** sh scripts/test-image-runtime.sh --image-agent。只连接一次性隔离库，使用合成图片和模拟服务商。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import sharp from 'sharp'
import { chatService, type Turn } from '../../apps/gateway/chat-service.ts'
import { endpoint, record } from '../../apps/gateway/deepseek.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { defaultAgentPolicy } from '../../packages/contracts/agent-settings.ts'
import type { ImageTool } from '../../apps/gateway/image-agent.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { readPolicy } from '../../apps/gateway/image-policy.ts'
import { runNext } from '../../apps/gateway/image-runner.ts'
import { imageVersions } from '../../apps/gateway/image-versions.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, Rejected, type Store } from '../../apps/gateway/store.ts'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { ImageMode, ImageResult, ImageStage, type ImageRequest } from '../../packages/contracts/image.ts'
import { imageReview,imageUsage } from '../../apps/gateway/image-usage.ts'
import { selection } from '../../apps/gateway/image-selection.ts'

// 两个入口故意复用会话号和原消息号，只有员工绑定、私有目录和图片内容不同。
const sessionId = randomUUID()
const sessionKey = digest('chat',sessionId)
async function fixture(store:Store,blue:boolean) {
  const who=await store.current()
  assert.ok(who)
  const binding=who
  const {employeeId}=binding
  const isolated=await store.transaction(binding,db=>db.query(
    "SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok"))
  assert.equal(isolated.rows[0].ok,true)
  const root=await mkdtemp('/tmp/image-agent-')
  const color=blue?'蓝色':'红色'
  const description=color+'的圆。'
  const width=64, height=64
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">'+
    '<circle cx="32" cy="32" r="25" fill="'+(blue?'blue':'red')+'"/></svg>'
  const bytes=await sharp(Buffer.from(svg)).png().toBuffer()
  let wakes=0, prompts=0, observations=0
  const submissions:ImageRequest[]=[]
  const mock={
    async submit(input:ImageRequest) {
      submissions.push(input)
      return {id:randomUUID(),status:'running' as const,progress:0,credits:null,cost:null,url:null}
    },
    async query(id:string) {
      return {id,status:'succeeded' as const,progress:100,credits:null,cost:null,url:id}
    },
    async download() { return {width,height,bytes,sha256:sha256(bytes)} },
  }
  let expected:ImageTool
  const request:typeof fetch=async(url,init)=>{
    assert.equal(url,endpoint)
    assert.equal(typeof init?.body,'string')
    const body:unknown=JSON.parse(String(init?.body))
    assert.ok(record(body) && Array.isArray(body.messages))
    const content=body.messages.at(-1).content
    const usage={prompt_tokens:31,completion_tokens:7}
    if(Array.isArray(content)) {
      assert.equal(expected,'analyze_image')
      assert.equal(body.tools,undefined)
      const uri=content.find(item=>item.type==='image_url')?.image_url.url
      assert.match(uri,/^data:image\/jpeg;base64,/u)
      const jpeg=Buffer.from(uri.split(',')[1],'base64')
      const center=await sharp(jpeg).extract({left:32,top:32,width:1,height:1}).raw().toBuffer()
      assert.ok(blue ? center[2]>230 && center[0]<20 : center[0]>230 && center[2]<20)
      observations++
      return Response.json({usage,choices:[{finish_reason:'stop',message:{
        role:'assistant',content:JSON.stringify({description}),
      }}]})
    }
    assert.ok(Array.isArray(body.tools) && body.tools.some(tool=>tool.function.name===expected))
    const reference=expected==='generate_from_reference'
    assert.deepEqual(body.tool_choice,reference ? {type:'function',function:{name:expected}} : 'auto')
    if(reference) assert.equal(body.messages.length,2)
    assert.ok(!JSON.stringify(body.messages).includes(blue?'红色':'蓝色'))
    assert.ok(!JSON.stringify(body.messages).includes('【参考图 #'))
    prompts++
    return Response.json({usage,choices:[{finish_reason:'tool_calls',message:{
      role:'assistant',content:null,tool_calls:[{type:'function',id:randomUUID(),function:{name:expected,arguments:reference?'{"decision":"generate"}':'{}'}}],
    }}]})
  }
  const images=imageApi(store,()=>{ wakes++ })
  const chat=chatService(store,'fixture-only',images,request,root)
  async function ask(sourceMessageId:string,raw:string,name:ImageTool,steps=1,previousEventKey?:string) {
    const selected=selection(raw)
    assert.equal(selected.error,undefined)
    const eventKey=digest('chat',sessionId,sourceMessageId)
    const turn:Turn={sessionKey,eventKey,previousEventKey,binding,refs:[],omitHistory:false,
      text:selected.instruction,selected:selected.selected,additional:selected.additional,aspectRatio:selected.aspectRatio,source:{sessionId,sourceMessageId,outputIndex:1}}
    if(name==='generate_from_reference') {
      turn.recoveryVersion=3
      turn.policy=structuredClone(defaultAgentPolicy)
      turn.omitHistory=true
    }
    assert.ok(await store.transaction(binding,db=>memoryStore(db,employeeId,randomUUID()).claim(turn)))
    expected=name
    const signal=AbortSignal.timeout(5000)
    const result=await chat.respond(turn,signal)
    const usage=await store.transaction(binding,db=>db.query(
      'SELECT status_code,input_tokens,output_tokens FROM app.chat_usage WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no',
      [employeeId,eventKey]))
    assert.deepEqual(usage.rows,Array.from({length:steps},()=>({status_code:ChatStatus.Completed,input_tokens:31,output_tokens:7})))
    assert.match(await chat.respond(turn,signal),/不会重复提交/u)
    return {result,eventKey}
  }
  async function generate(edit:boolean) {
    const {result,eventKey}=edit ? await ask('edit','把第一张背景换成海边','edit_image') :
      await ask('create','画一个'+color+'的圆','generate_image')
    assert.match(result,/任务已登记/u)
    for(let step=0;step<2;step++) assert.ok(await runNext(store,{root,policy:readPolicy,mock}))
    assert.deepEqual(submissions.at(-1)?.reference,edit?bytes:undefined)
    const tasks=await store.transaction(binding,db=>db.query<{taskId:string;assetId:string}>(
      'SELECT task_id AS "taskId",output_asset_id::text AS "assetId" FROM app.image_task '+
      'WHERE employee_id=$1 AND session_key=$2 AND event_key=$3 AND stage_code=$4 AND result_code=$5',
      [employeeId,sessionKey,eventKey,ImageStage.Finished,ImageResult.Success]))
    assert.equal(tasks.rowCount,1)
    return tasks.rows[0]
  }
  const versions=(taskId:string)=>store.transaction(binding,db=>imageVersions(db,employeeId,taskId,null))
  async function inspect(own:string,foreign:string) {
    const question='这张图里是什么颜色的形状？'
    const ref=(asset:string)=>'【参考图 #'+asset+'】'
    const answer=await ask('inspect',ref(own)+question,'analyze_image',2)
    assert.ok(answer.result.includes(description))
    const denied=await ask('inspect-foreign',ref(foreign)+question,'analyze_image')
    assert.match(denied.result,/不可用|找不到/u)
    assert.match((await ask('edit-foreign',ref(foreign)+'换成海边背景','edit_image')).result,/找不到该内容/u)
    assert.deepEqual([observations,wakes,submissions.length],[1,1,1])
  }
  async function check(original:string,foreignTask:string,foreignAsset:string) {
    const updated=await generate(true)
    const page=await versions(updated.taskId)
    assert.deepEqual(page.items.map(item=>[item.assetId,item.versionNo,item.parentVersionNo]),
      [[updated.assetId,2,1],[original,1,null]])
    await assert.rejects(versions(foreignTask),error=>error instanceof Rejected && error.code===Reason.NotFound)
    const count=await store.transaction(binding,db=>db.query('SELECT count(*)::int AS total FROM app.image_task'))
    assert.equal(count.rows[0].total,2)
    assert.deepEqual([prompts,observations,wakes,submissions.length],[5,1,2,2])
    const stale=await ask('stale','再浅一点','edit_image',1,digest('chat',sessionId,'create'))
    assert.match(stale.result,/请说明/u)
    const follow=await ask('further','再浅一点','edit_image',1,digest('chat',sessionId,'edit'))
    assert.match(follow.result,/任务已登记/u)
    for(let step=0;step<2;step++) assert.ok(await runNext(store,{root,policy:readPolicy,mock}))
    const continued=await versions(updated.taskId)
    assert.equal(continued.items[0].parentVersionNo,2)
    assert.equal(continued.items[0].versionNo,3)
    assert.equal(submissions.length,3)
    const ref=(id:string)=>'【参考图 #'+id+'】'
    const request='【比例 4:3】把第一张和第二张图合成一张插画'
    const invalid=await ask('foreign-extra',ref(original)+ref(foreignAsset)+request,'generate_from_reference')
    assert.match(invalid.result,/找不到该内容/u)
    assert.equal(wakes,3)
    const combined=await ask('combine',ref(updated.assetId)+ref(original)+ref(continued.items[0].assetId)+request.replace('第一张和','第一张、第三张和'),'generate_from_reference')
    assert.match(combined.result,/任务已登记/u)
    for(let step=0;step<2;step++) assert.ok(await runNext(store,{root,policy:readPolicy,mock}))
    assert.equal(submissions[3].aspectRatio,'4:3')
    assert.deepEqual(submissions[3].additionalReferences,[bytes,bytes])
    const refs=await store.transaction(binding,db=>db.query('SELECT asset_id::text FROM app.image_reference ORDER BY position_no'))
    assert.deepEqual(refs.rows.map(row=>row.asset_id),[original,continued.items[0].assetId])
    const next=await ask('lighter','再浅一点','edit_image',1,combined.eventKey)
    assert.match(next.result,/任务已登记/u)
    for(let step=0;step<2;step++) assert.ok(await runNext(store,{root,policy:readPolicy,mock}))
    assert.equal(submissions[4].aspectRatio,'4:3')
    assert.equal(submissions[4].additionalReferences,undefined)
    await store.transaction(binding,async db=>{
      for(const period of ['10','20','30']) {
        const usage=await imageUsage(db,employeeId,period)
        assert.equal(usage.attempts,0)
        assert.equal(usage.periodCode,Number(period))
        if(period==='30') assert.equal(usage.modelCalls,prompts+observations)
      }
      await assert.rejects(imageUsage(db,employeeId,'40'),{code:Reason.InvalidField})
      assert.deepEqual(await imageReview(db,employeeId,updated.taskId),{
        statusCode:null,summary:null,credits:null,costCny:null,ratio:'1:1',
      })
      await assert.rejects(imageReview(db,employeeId,foreignTask),{code:Reason.NotFound})
    })
  }
  return {generate,inspect,check}
}

assert.equal(process.argv[2],'--isolated')
const policy=readPolicy()
assert.ok(policy.mode===ImageMode.Mock && !policy.key)
const first=createStore(BindingSlot.A), second=createStore(BindingSlot.B)
try {
  const a=await fixture(first,true), b=await fixture(second,false)
  const left=await a.generate(false), right=await b.generate(false)
  assert.notEqual(left.assetId,right.assetId)
  await a.inspect(left.assetId,right.assetId)
  await b.inspect(right.assetId,left.assetId)
  await a.check(left.assetId,right.taskId,right.assetId)
  await b.check(right.assetId,left.taskId,left.assetId)
  console.info('PASS 两账号同会话同消息号，原生工具模拟生成 2 次、连续及多参考改图 8 次、视觉 2 次。越权、重放、版本与用量隔离通过，真实外发 0 次。')
} finally {
  await Promise.all([first.close(),second.close()])
}
