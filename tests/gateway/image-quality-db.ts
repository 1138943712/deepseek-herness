/** sh scripts/test-image-runtime.sh --image-quality。仅供断网临时库，生成任务由 SQL 合成，视觉只使用测试替身。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { PoolClient } from 'pg'
import sharp from 'sharp'
import { publish } from '../../apps/gateway/assets.ts'
import { registerUsage } from '../../apps/gateway/chat-service.ts'
import { endpoint } from '../../apps/gateway/deepseek.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { qualityNext, qualityTemplateVersion, referenceQualityTemplateVersion } from '../../apps/gateway/image-quality.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import type { Asset } from '../../packages/contracts/assets.ts'
import { BindingSlot } from '../../packages/contracts/enums.ts'
import { ImageEngine } from '../../packages/contracts/image-engine.ts'

const key='quality-fixture-no-service'
const tasks=Array.from({length:23},()=>randomUUID())
const session=digest('session')
const scores={subject:10,color:10,background:10,text:10,distortion:10}
const usage={prompt_tokens:571,completion_tokens:36}
async function fixture(store:Store,blue:boolean) {
  const binding=await store.current()
  assert.ok(binding)
  const who=binding
  const id=who.employeeId
  const isolated=await store.transaction(who,db=>db.query(
    "SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok"))
  assert.equal(isolated.rows[0].ok,true)
  const root=await mkdtemp('/tmp/image-quality-')
  const colors=blue?['blue','red','green','white']:['red','blue','white','green']
  const assets:Asset[]=[]
  async function add(background:string,rectangle=false,transaction?:PoolClient) {
    const canvas=sharp({create:{width:64,height:64,channels:3,background:rectangle?'white':background}})
    if(rectangle) canvas.composite([{input:{create:{width:32,height:26,channels:3,background}}}])
    const data=await canvas.png().toBuffer()
    const asset={assetId:String(800+assets.length),publicId:randomUUID(),width:64,height:64,
      byteSize:data.length,sha256:sha256(data)}
    await publish(root,asset,data,async()=>{
      const save=(db:PoolClient)=>db.query(`INSERT INTO app.asset
        (employee_id,asset_id,public_id,sha256,byte_size,width,height) VALUES ($1,$2,$3,$4,$5,64,64)`,
      [id,asset.assetId,asset.publicId,asset.sha256,data.length])
      if(transaction) await save(transaction)
      else await store.transaction(who,save)
    })
    assets.push(asset)
    return asset
  }
  for(const color of colors.slice(1)) await add(color)
  // 员工之间使用完全相同的任务号、消息号、会话和素材号，色彩排列相反。
  async function ready(n:number,criteria:string,rectangle=false,local=false) {
    const source=rectangle?await add(colors[1],true):assets[0]
    const task=tasks[n],event=digest('quality',task),attempt=randomUUID()
    return store.transaction(who,async db=>{
      await db.query(`INSERT INTO app.image_task
        (employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,execution_mode_code,
        input_type_code,request_text,stage_code,reference_asset_id,reference_sha256,request_scope_code,engine_code)
        VALUES ($1,$2,$3,$4,$5,$6,'gpt-image-2.6',20,20,'合成自助订单',10,$7,$8,20,$9)`,
      [id,task,who.version,session,event,digest(task),source.assetId,source.sha256,local?ImageEngine.Local:ImageEngine.Provider])
      if(!rectangle) for(let index=1;index<=2;index++)
        await db.query('INSERT INTO app.image_reference VALUES ($1,$2,$3,$4,$5)',
          [id,task,index+1,assets[index].assetId,assets[index].sha256])
      await db.query('INSERT INTO app.image_quality(employee_id,task_id,criteria) VALUES ($1,$2,$3)',[id,task,criteria])
      const run=randomUUID()
      await db.query(`UPDATE app.image_task SET execution_id=$3,lease_until=clock_timestamp()+interval '30 seconds'
        WHERE employee_id=$1 AND task_id=$2`,[id,task,run])
      const output=await add(colors[0],rectangle,db)
      if(local) {
        await db.query(`UPDATE app.image_task SET stage_code=50,result_code=10,progress=100,output_asset_id=$3
          WHERE employee_id=$1 AND task_id=$2`,[id,task,output.assetId])
        return output
      }
      const reserve=await db.query(`SELECT app.reserve_image($1,$2,$3,'fixture','mock',$4,'[]') AS code`,
        [task,run,attempt,digest(task)])
      assert.equal(reserve.rows[0].code,200)
      await db.query('UPDATE app.image_task SET stage_code=30,result_code=30 WHERE employee_id=$1 AND task_id=$2',[id,task])
      const provider=id+String(n)
      await db.query(`INSERT INTO app.image_evidence (employee_id,attempt_id,provider_task_id,receipt_digest)
        VALUES ($1,$2,$3,$4)`,[id,attempt,provider,digest(provider)])
      await db.query('UPDATE app.image_attempt SET provider_task_id=$3 WHERE employee_id=$1 AND attempt_id=$2',[id,attempt,provider])
      await db.query('UPDATE app.image_task SET stage_code=40,result_code=NULL WHERE employee_id=$1 AND task_id=$2',[id,task])
      await db.query(`UPDATE app.image_task SET stage_code=50,result_code=10,output_asset_id=$3
        WHERE employee_id=$1 AND task_id=$2`,[id,task,output.assetId])
      return output
    })
  }
  function version(n:number) {
    if(n===18) return 104 // 升级前已登记、尚未结算的旧协议质检。
    if(n>=13) return referenceQualityTemplateVersion
    return n===5 && !blue?102:qualityTemplateVersion
  }
  async function inspect(n:number,status:number,billed:number|null,tokens:number|null,summary?:RegExp) {
    const data=await store.transaction(who,db=>db.query(`SELECT q.status_code,q.criteria,q.summary,t.result_code,
      u.status_code AS usage_status,u.input_tokens,u.output_tokens FROM app.image_quality q
      JOIN app.image_task t USING(employee_id,task_id)
      LEFT JOIN app.chat_usage u ON u.employee_id=q.employee_id AND u.event_key=$1 AND u.template_version=$2
      WHERE q.task_id=$3`,[digest('image-quality',digest('quality',tasks[n])),version(n),tasks[n]]))
    assert.equal(data.rowCount,1)
    const row=data.rows[0]
    assert.equal(row.result_code,10)
    assert.equal(row.status_code,status)
    assert.equal(row.criteria,null)
    assert.equal(row.usage_status,billed)
    assert.equal(row.input_tokens,tokens)
    assert.equal(row.output_tokens,tokens?usage.completion_tokens:null)
    if(status===50) assert.equal(row.summary,null)
    else {
      assert.match(row.summary,summary??(blue?/未见明显问题/u:/颜色/u))
      assert.ok(row.summary.length<=300)
      assert.doesNotMatch(row.summary,/瓶身|黄杯|白标|圆盖|木柄|金边|秋季特惠|春季特惠/u)
    }
  }
  async function interrupt(n:5|17|18) {
    await ready(n,n===5?'合成中断':'参考原图创作，合成中断')
    const task=tasks[n],eventKey=digest('image-quality',digest('quality',task))
    await store.transaction(who,async db=>{
      await db.query('UPDATE app.image_quality SET status_code=20 WHERE employee_id=$1 AND task_id=$2',[id,task])
      assert.ok(await memoryStore(db,id,randomUUID()).claim({eventKey,sessionKey:session}))
      assert.ok(await registerUsage(db,id,eventKey,version(n)))
    })
  }
  return {store,blue,root,colors,ready,inspect,interrupt}
}

async function verify(f:Awaited<ReturnType<typeof fixture>>) {
  let calls=0
  const {store,root,blue,colors}=f
  const criteria=blue?'保留蓝色':'保留红色'
  const invoke=(request:typeof fetch)=>qualityNext(store,key,root,request)
  async function verifyMedia(url:Parameters<typeof fetch>[0],init:RequestInit|undefined,expected:string,compare=false,readbackCount=0) {
    calls++
    assert.equal(url,endpoint)
    const body=JSON.parse(String(init?.body))
    assert.equal(body.tools,undefined)
    assert.equal(body.tool_choice,'none')
    assert.equal(body.temperature,compare?0:undefined)
    assert.equal(body.messages.length,2)
    const [text,...parts]=body.messages[1].content
    assert.deepEqual(JSON.parse(text.text),{criteria:expected,referenceCount:3,...(readbackCount?{readbackCount}:{})})
    assert.equal(parts.length,compare?8:4)
    for(const [n,expectedColor] of colors.entries()) {
      if(compare) assert.deepEqual(parts[2*n],{type:'text',text:n?'参考图 R'+n:'待检成品 C'})
      const part=parts[compare?2*n+1:n]
      assert.equal(part.type,'image_url')
      const jpeg=Buffer.from(part.image_url.url.split(',')[1],'base64')
      const pixel=await sharp(jpeg).extract({left:12,top:12,width:1,height:1}).raw().toBuffer()
      const [r,g,b]=pixel
      const color=Math.min(r,g,b)>220?'white':r>220?'red':b>220?'blue':g>110?'green':'unknown'
      assert.equal(color,expectedColor)
    }
    return body.messages[0].content
  }
  const request:typeof fetch=async(url,init)=>{
    await verifyMedia(url,init,criteria)
    return Response.json({usage,choices:[{finish_reason:'stop',message:{role:'assistant',
      content:JSON.stringify({...scores,color:blue?10:20})}}]})
  }
  await f.ready(0,criteria)
  assert.deepEqual((await Promise.all([invoke(request),invoke(request)])).sort(),[false,true])
  assert.equal(calls,1)
  await f.inspect(0,blue?30:40,20,usage.prompt_tokens)
  await f.ready(1,criteria)
  await invoke(async()=>{calls++;throw new DOMException('synthetic','TimeoutError')})
  assert.equal(await invoke(request),false)
  await f.inspect(1,50,30,null)
  await f.ready(2,criteria)
  await invoke(async()=>{
    calls++
    return Response.json({usage,choices:[{finish_reason:'stop',message:{role:'assistant',
      content:JSON.stringify({...scores,extra:'再次下单'})}}]})
  })
  await f.inspect(2,50,30,usage.prompt_tokens)
  await f.ready(3,'密钥='+key)
  await invoke(request)
  await f.inspect(3,50,null,null)
  const missing=await f.ready(4,criteria)
  await unlink(join(root,missing.publicId+'.png'))
  await invoke(request)
  await f.inspect(4,50,null,null)
  assert.equal(calls,3)
  const reply=(content:object)=>Response.json({usage,choices:[{finish_reason:'stop',message:{
    role:'assistant',content:JSON.stringify(content)}}]})
  await f.ready(6,'海报标题“春季上新”，时间“今晚 20:00 开抢”')
  await invoke(async(_,init)=>{
    calls++
    const body=JSON.parse(String(init?.body))
    assert.match(body.messages[0].content,/readback/u)
    assert.doesNotMatch(body.messages[0].content,/春季上新|20:00/u)
    const [text,...images]=body.messages[1].content
    assert.deepEqual(JSON.parse(text.text),{criteria:'海报标题指定文字，时间指定文字',referenceCount:3,readbackCount:2})
    assert.equal(images.length,4)
    return reply({...scores,readback:['春季上新','今晚 20:15 开抢']})
  })
  await f.inspect(6,40,20,usage.prompt_tokens,/^画面文字与指定内容不一致，请核对。$/u)
  await f.ready(7,'画一个正方形',true)
  await invoke(async()=>{calls++;return reply(scores)})
  await f.inspect(7,40,20,usage.prompt_tokens,/正方形.*32×26/u)
  await f.ready(8,'只换背景，其他不变',true)
  await invoke(async()=>{calls++;return reply({...scores,extra:10})})
  await f.inspect(8,40,30,usage.prompt_tokens,/主体颜色.*视觉质检未完成/u)
  await f.ready(9,'画一个正方形',true)
  await qualityNext(store,undefined,root,request)
  await f.inspect(9,40,null,null,/正方形.*视觉质检未完成/u)
  await f.ready(10,'只换背景，其他不变',true)
  await invoke(async()=>{calls++;return reply(scores)})
  await f.inspect(10,40,20,usage.prompt_tokens,/^主体颜色与原图有差异，请核对。$/u)
  // 摘要和尺寸合法，但主体和底色与复算不一致。即使有可用的模型密钥也只能本地核对。
  await f.ready(11,'只把背景换成淡蓝色',true,true)
  assert.equal(await invoke(request),true)
  await f.inspect(11,40,null,null,/与原图复算不一致/u)
  await f.ready(12,'无法还原的换底指令',true,true)
  assert.equal(await invoke(request),true)
  await f.inspect(12,50,null,null)
  assert.equal(calls,7)

  const variation='参考原图创作，'+criteria
  const comparison=[
    {reference:1,original:blue?'红色瓶身白标':'蓝色瓶身白标',observed:blue?'左侧红色瓶身白标':'左侧蓝色瓶身白标'},
    {reference:2,original:'黄杯与木柄',observed:'右侧黄杯与木柄'},
    {reference:3,original:'圆盖带金边',observed:'左下圆盖带金边'},
  ].map(item=>({...item,match:10,shape:10,color:10,logo:10,details:10}))
  const [first,second,third]=comparison
  await f.ready(13,variation)
  const references:typeof fetch=async(url,init)=>{
    const instructions=await verifyMedia(url,init,variation,true)
    for(const name of ['comparison',...Object.keys(first)]) assert.ok(instructions.includes(name))
    const changed={...third,observed:'圆盖标志不同边缘模糊',logo:20,details:30}
    return reply({...scores,comparison:blue?comparison:[first,second,changed]})
  }
  assert.deepEqual((await Promise.all([invoke(references),invoke(references)])).sort(),[false,true])
  await f.inspect(13,blue?30:40,20,usage.prompt_tokens,blue?/外形、颜色、Logo 和关键细节/u:/参考图3.*Logo.*关键细节.*复核/u)
  // 旧分数不能冒充已对比，保留已知用量和未确认状态。
  await f.ready(14,variation)
  await invoke(async()=>{calls++;return reply(scores)})
  await f.inspect(14,40,30,usage.prompt_tokens,/对照原图复核.*质检未完成/u)
  // 模型误报全通过时，单色主体差异仍然可见。明确改色后只按用户新要求检查。
  await f.ready(15,'参考原图创作，主体放在新的场景',true)
  await invoke(async()=>{calls++;return reply({...scores,comparison:[first]})})
  await f.inspect(15,40,20,usage.prompt_tokens,/主体颜色与原图有明显差异/u)
  await f.ready(16,'参考原图创作，把主体改成'+(blue?'蓝色':'红色'),true)
  await invoke(async()=>{calls++;return reply({...scores,comparison:[first]})})
  await f.inspect(16,30,20,usage.prompt_tokens,/关键细节未见明显偏差/u)
  // 旧矩阵、重复引用都不能替代逐图定位。服务返回的用量照实保留。
  for(const [n,rows] of [[19,comparison.map(()=>[10,10,10,10])],[20,[first,first,third]]] as const) {
    await f.ready(n,variation)
    await invoke(async()=>{calls++;return reply({...scores,comparison:rows})})
    await f.inspect(n,40,30,usage.prompt_tokens,/对照原图复核.*质检未完成/u)
  }
  // 虽然总评无异常且另两件保留，遗漏任一件仍须提醒，不得以多数结果放行。
  await f.ready(21,variation)
  const missingProduct={...second,observed:'未找到对应黄杯',match:20,shape:30,color:30,logo:30,details:30}
  await invoke(async(url,init)=>{
    await verifyMedia(url,init,variation,true)
    return reply({...scores,comparison:[first,missingProduct,third]})
  })
  await f.inspect(21,40,20,usage.prompt_tokens,/参考图2.*未找到对应主体.*复核/u)
  // 商品均能匹配时仍盲读标题。两账号采用相反的预期，不能串用另一个账号的文字。
  const title=blue?'秋季特惠':'春季特惠'
  await f.ready(22,variation+'，海报标题“'+title+'”')
  await invoke(async(url,init)=>{
    const instructions=await verifyMedia(url,init,variation+'，海报标题指定文字',true,1)
    assert.match(instructions,/readback/u)
    assert.doesNotMatch(instructions,/秋季特惠|春季特惠/u)
    return reply({...scores,comparison,readback:['秋季特惠']})
  })
  await f.inspect(22,blue?30:40,20,usage.prompt_tokens,blue?/未见明显偏差/u:/画面文字与指定内容不一致/u)
  assert.equal(calls,15)
}

const timeout=process.argv[3]==='--image-quality-timeout'
assert.deepEqual(process.argv.slice(2),['--isolated',timeout?'--image-quality-timeout':'--image-quality'])
assert.equal(qualityTemplateVersion,103)
assert.equal(referenceQualityTemplateVersion,105)
const a=createStore(BindingSlot.A),b=createStore(BindingSlot.B)
try {
  const fixtures=await Promise.all([fixture(a,true),fixture(b,false)])
  await Promise.all(fixtures.map(verify))
  console.log('PASS 双账号质检并发领取、三图和成品隔离、逐图一致性、标题盲读、主体和比例告警、用量结算、超时不重发、异常协议和文件保护，真实外发 0 次。')
  if(timeout) {
    let calls=0
    for(const f of fixtures) {
      await f.interrupt(5)
      await f.interrupt(17)
      await f.interrupt(18)
    }
    const next=(f:typeof fixtures[number])=>qualityNext(f.store,key,f.root,async()=>{calls++; throw Error()})
    for(const f of fixtures) assert.equal(await next(f),false)
    await wait(91_000)
    for(const f of fixtures) {
      assert.equal(await next(f),true)
      await f.inspect(5,50,30,null)
      assert.equal(await next(f),true)
      await f.inspect(17,40,30,null,/质检未完成.*对照原图复核/u)
      assert.equal(await next(f),true)
      await f.inspect(18,40,30,null,/质检未完成.*对照原图复核/u)
      assert.equal(await next(f),false)
    }
    assert.equal(calls,0)
    console.log('PASS 双账号中断后实际等待 91 秒，模板 102 至 105 超时只结束原质检，保留未确认用量，未重发。')
  }
} finally {
  await Promise.all([a.close(),b.close()])
}
