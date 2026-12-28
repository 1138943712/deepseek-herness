/** sh scripts/test-image-runtime.sh --image-local。只用断网临时库、合成图片和占位密钥。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir } from 'node:fs/promises'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import sharp from 'sharp'
import { find, image, publish } from '../../apps/gateway/assets.ts'
import { registerImage } from '../../apps/gateway/image-api.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { readPolicy } from '../../apps/gateway/image-policy.ts'
import { qualityNext } from '../../apps/gateway/image-quality.ts'
import { runNext } from '../../apps/gateway/image-runner.ts'
import { imageReview, imageUsage } from '../../apps/gateway/image-usage.ts'
import { imageVersions } from '../../apps/gateway/image-versions.ts'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { ImageEngine } from '../../packages/contracts/image-engine.ts'
import { ImageQuality } from '../../packages/contracts/image-quality.ts'
import { ImageMode, ImageResult, ImageStage, type ImageInput } from '../../packages/contracts/image.ts'

const key='local-test-only'
const policy=()=>({mode:ImageMode.Live,selfService:true,key})
let calls=0
function deny():never {
  calls++
  throw Error('本地任务禁止调用模型和生图服务商')
}

async function fixture(store:Store) {
  const binding=await store.current()
  assert.ok(binding)
  const who=binding
  const id=who.employeeId
  const isolated=await store.transaction(who,db=>db.query(
    "SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok"))
  assert.equal(isolated.rows[0].ok,true)
  const root=await mkdtemp('/tmp/image-local-')
  const isA=id==='101'
  const subject=isA?[25,80,190]:[15,155,45]
  const width=isA?128:96,height=isA?96:128
  const aspectRatio=isA?'4:3':'3:4'
  const instruction=isA?'只把背景换成淡粉色，其他保持不变':'只把背景改成淡蓝色，其他保持不变'
  async function upload(assetId:string,gradient:boolean) {
    const rgb=Buffer.alloc(width*height*3)
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      const inside=x>=24 && x<width-24 && y>=24 && y<height-24
      rgb.set(inside?subject:gradient?[x,200,140]:[255,255,255],(y*width+x)*3)
    }
    const bytes=await sharp(rgb,{raw:{width,height,channels:3}}).png().toBuffer()
    const asset={assetId,publicId:randomUUID(),width,height,byteSize:bytes.length,sha256:sha256(bytes)}
    await publish(root,asset,bytes,async()=>{
      await store.transaction(who,db=>db.query(`INSERT INTO app.asset
        (employee_id,asset_id,public_id,sha256,byte_size,width,height) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id,assetId,asset.publicId,asset.sha256,bytes.length,width,height]))
    })
    return {asset,bytes,rgb}
  }
  // 同会话号、消息号和素材号，两个员工的主体、颜色与尺寸均不同。渐变底图各自独有。
  const flat=await upload('9401',false)
  const complex=await upload(isA?'9402':'9403',true)
  const input=(assetId:string,sourceMessageId:string):ImageInput=>({
    sessionId:'local-edit',sourceMessageId,outputIndex:1,inputTypeCode:20,referenceAssetIds:[assetId],
    instruction,aspectRatio,
  })
  const register=(data:ImageInput,verified=true)=>store.transaction(who,db=>registerImage(db,who,data,policy(),verified,true))
  const run=()=>runNext(store,{root,policy,chatKey:key,analyze:deny,optimize:deny,
    mock:{submit:deny,query:deny,download:deny}})
  const check=()=>qualityNext(store,key,root,deny)
  async function processOne(data:ImageInput) {
    const [first,second]=await Promise.all([register(data),register(data)])
    assert.notEqual(first.created,second.created)
    assert.equal(first.task.taskId,second.task.taskId)
    assert.equal(first.task.stageCode,ImageStage.Registered)
    assert.equal(first.task.engineCode,ImageEngine.Local)
    assert.deepEqual((await Promise.all([run(),run()])).sort(),[false,true])
    assert.equal(await run(),false)
    const replay=await register(data)
    assert.equal(replay.created,false)
    assert.equal(replay.task.taskId,first.task.taskId)
    assert.equal(replay.task.stageCode,ImageStage.Finished)
    assert.equal(replay.task.engineCode,ImageEngine.Local)
    assert.equal(calls,0)
    return replay.task
  }
  async function verify() {
    const data=input(flat.asset.assetId,'flat')
    await assert.rejects(register(data,false),{code:Reason.Forbidden})
    const task=await processOne(data)
    assert.equal(task.resultCode,ImageResult.Success)
    assert.equal(task.progress,100)
    assert.ok(task.publicId && task.assetId)
    const publicId=task.publicId
    const result=await store.transaction(who,db=>find(db,id,'public_id',publicId))
    assert.equal(result.assetId,task.assetId)
    assert.notEqual(result.publicId,flat.asset.publicId)
    const family=await store.transaction(who,db=>imageVersions(db,id,task.taskId,null))
    assert.deepEqual(family.items.map(item=>item.assetId),[result.assetId])
    assert.deepEqual(await image(root,flat.asset,'download'),flat.bytes)
    const output=await image(root,result,'download')
    const {data:edited,info}=await sharp(output).removeAlpha().raw().toBuffer({resolveWithObject:true})
    assert.deepEqual([info.width,info.height,info.channels],[width,height,3])
    const target=isA?[252,212,228]:[205,235,254]
    const expected=Buffer.from(flat.rgb)
    for(let i=0;i<expected.length;i+=3) if(expected[i]===255) expected.set(target,i)
    assert.ok(edited.equals(expected),'只允许改变原图连通的白底，主体每个像素保持不变')
    await assert.rejects(register({...data,instruction:'只把背景换成淡黄色，其他保持不变'}),{code:Reason.Conflict})
    const failed=await processOne(input(complex.asset.assetId,'complex'))
    assert.equal(failed.resultCode,ImageResult.Failed)
    assert.equal(failed.failureCode,Reason.UnsupportedImageOptions)
    assert.equal(failed.assetId,null)
    assert.equal(await run(),false)
    assert.equal((await readdir(root)).length,3)
    return {taskId:task.taskId,result}
  }
  async function reviewAndUsage(taskId:string) {
    assert.deepEqual((await Promise.all([check(),check()])).sort(),[false,true])
    assert.equal(await check(),false)
    await store.transaction(who,async db=>{
      const review=await imageReview(db,id,taskId)
      assert.equal(review.statusCode,ImageQuality.Passed)
      assert.equal(review.engineCode,ImageEngine.Local)
      assert.deepEqual([review.ratio,review.width,review.height,review.credits,review.costCny],[aspectRatio,width,height,0,'0'])
      const usage=await imageUsage(db,id,'30')
      assert.deepEqual([usage.localTasks,usage.localSuccesses,usage.attempts,usage.credits,usage.modelCalls],[2,1,0,0,0])
      const checks=await db.query('SELECT status_code,criteria FROM app.image_quality ORDER BY status_code')
      assert.deepEqual(checks.rows,[{status_code:ImageQuality.Passed,criteria:null},
        {status_code:ImageQuality.Unavailable,criteria:null}])
      const {rows}=await db.query(`SELECT engine_code,request_text,
        (SELECT count(*)::int FROM app.image_attempt) AS attempts,
        (SELECT count(*)::int FROM app.chat_usage) AS models FROM app.image_task`)
      assert.equal(rows.length,2)
      for(const row of rows) assert.deepEqual(row,{engine_code:ImageEngine.Local,request_text:null,attempts:0,models:0})
    })
  }
  async function rejectOther(other:Awaited<ReturnType<typeof verify>>,source:string) {
    for(const assetId of [source,other.result.assetId])
      await assert.rejects(register(input(assetId,'cross')),{code:Reason.NotFound})
    await assert.rejects(store.transaction(who,db=>find(db,id,'public_id',other.result.publicId)),{code:Reason.NotFound})
    await assert.rejects(image(root,other.result,'download'),{code:'ENOENT'})
    await assert.rejects(store.transaction(who,db=>imageReview(db,id,other.taskId)),{code:Reason.NotFound})
    await assert.rejects(store.transaction(who,db=>imageVersions(db,id,other.taskId,null)),{code:Reason.NotFound})
    assert.equal(await run(),false)
  }
  return {verify,rejectOther,reviewAndUsage,source:complex.asset.assetId}
}

assert.deepEqual(process.argv.slice(2),['--isolated','--image-local'])
const config=readPolicy()
assert.ok(config.mode===ImageMode.Mock && !config.key)
const blocked=mock.method(https,'request',deny)
const model=mock.method(globalThis,'fetch',deny)
syncBuiltinESMExports()
const stores=[createStore(BindingSlot.A),createStore(BindingSlot.B)]
try {
  const [a,b]=await Promise.all(stores.map(fixture))
  const [one,two]=await Promise.all([a.verify(),b.verify()])
  await Promise.all([a.rejectOther(two,b.source),b.rejectOther(one,a.source)])
  await Promise.all([a.reviewAndUsage(one.taskId),b.reviewAndUsage(two.taskId)])
  assert.deepEqual(await readdir('/opt/image-ledger'),[])
  assert.equal(calls,0)
  console.log('PASS 双账号同编号换底、主体全像素保留、重放与并发领取、跨账号拒绝、复杂底图安全停止，外发与计费记录均为 0。')
} finally {
  blocked.mock.restore()
  model.mock.restore()
  syncBuiltinESMExports()
  await Promise.all(stores.map(store=>store.close()))
}
