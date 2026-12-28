/** sh scripts/test-image-runtime.sh --image-quality。仅供断网临时库，生成任务由 SQL 合成，视觉只使用测试替身。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import sharp from 'sharp'
import { publish } from '../../apps/gateway/assets.ts'
import { registerUsage } from '../../apps/gateway/chat-service.ts'
import { endpoint } from '../../apps/gateway/deepseek.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { qualityNext, qualityTemplateVersion } from '../../apps/gateway/image-quality.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import type { Asset } from '../../packages/contracts/assets.ts'
import { BindingSlot } from '../../packages/contracts/enums.ts'

const key='quality-fixture-no-service'
const tasks=Array.from({length:6},()=>randomUUID())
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
  async function add(background:string) {
    const data=await sharp({create:{width:64,height:64,channels:3,background}}).png().toBuffer()
    const asset={assetId:String(800+assets.length),publicId:randomUUID(),width:64,height:64,
      byteSize:data.length,sha256:sha256(data)}
    await publish(root,asset,data,async()=>{
      await store.transaction(who,db=>db.query(`INSERT INTO app.asset
        (employee_id,asset_id,public_id,sha256,byte_size,width,height) VALUES ($1,$2,$3,$4,$5,64,64)`,
      [id,asset.assetId,asset.publicId,asset.sha256,data.length]))
    })
    assets.push(asset)
    return asset
  }
  for(const color of colors.slice(1)) await add(color)
  // 员工之间使用完全相同的任务号、消息号、会话和素材号，色彩排列相反。
  async function ready(n:number,criteria:string) {
    const output=await add(colors[0])
    const task=tasks[n],event=digest('quality',task),attempt=randomUUID()
    await store.transaction(who,async db=>{
      await db.query(`INSERT INTO app.image_task
        (employee_id,task_id,auth_version,session_key,event_key,fingerprint,model_id,execution_mode_code,
        input_type_code,request_text,stage_code,reference_asset_id,reference_sha256,request_scope_code)
        VALUES ($1,$2,$3,$4,$5,$6,'gpt-image-2.6',20,20,'合成自助订单',10,800,$7,20)`,
      [id,task,who.version,session,event,digest(task),assets[0].sha256])
      for(let index=1;index<=2;index++)
        await db.query('INSERT INTO app.image_reference VALUES ($1,$2,$3,$4,$5)',
          [id,task,index+1,assets[index].assetId,assets[index].sha256])
      await db.query('INSERT INTO app.image_quality(employee_id,task_id,criteria) VALUES ($1,$2,$3)',[id,task,criteria])
      const run=randomUUID()
      await db.query(`UPDATE app.image_task SET execution_id=$3,lease_until=clock_timestamp()+interval '30 seconds'
        WHERE employee_id=$1 AND task_id=$2`,[id,task,run])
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
    })
    return output
  }
  async function inspect(n:number,status:number,billed:number|null,tokens:number|null) {
    const data=await store.transaction(who,db=>db.query(`SELECT q.status_code,q.criteria,q.summary,t.result_code,
      u.status_code AS usage_status,u.input_tokens,u.output_tokens FROM app.image_quality q
      JOIN app.image_task t USING(employee_id,task_id)
      LEFT JOIN app.chat_usage u ON u.employee_id=q.employee_id AND u.event_key=$1 AND u.template_version=$2
      WHERE q.task_id=$3`,[digest('image-quality',digest('quality',tasks[n])),qualityTemplateVersion,tasks[n]]))
    assert.equal(data.rowCount,1)
    const row=data.rows[0]
    assert.equal(row.result_code,10)
    assert.equal(row.status_code,status)
    assert.equal(row.criteria,null)
    assert.equal(row.usage_status,billed)
    assert.equal(row.input_tokens,tokens)
    assert.equal(row.output_tokens,tokens?usage.completion_tokens:null)
    if(status===50) assert.equal(row.summary,null)
    else assert.match(row.summary,blue?/未见明显问题/u:/颜色/u)
  }
  async function interrupt() {
    await ready(5,'合成中断')
    const task=tasks[5],eventKey=digest('image-quality',digest('quality',task))
    await store.transaction(who,async db=>{
      await db.query('UPDATE app.image_quality SET status_code=20 WHERE employee_id=$1 AND task_id=$2',[id,task])
      assert.ok(await memoryStore(db,id,randomUUID()).claim({eventKey,sessionKey:session}))
      assert.ok(await registerUsage(db,id,eventKey,qualityTemplateVersion))
    })
  }
  return {store,blue,root,colors,ready,inspect,interrupt}
}

async function verify(f:Awaited<ReturnType<typeof fixture>>) {
  let calls=0
  const {store,root,blue,colors}=f
  const criteria=blue?'保留蓝色':'保留红色'
  const invoke=(request:typeof fetch)=>qualityNext(store,key,root,request)
  const request:typeof fetch=async(url,init)=>{
    calls++
    assert.equal(url,endpoint)
    const body=JSON.parse(String(init?.body))
    assert.equal(body.tools,undefined)
    assert.equal(body.tool_choice,'none')
    assert.equal(body.messages.length,2)
    const [text,...media]=body.messages[1].content
    assert.deepEqual(JSON.parse(text.text),{criteria,referenceCount:3})
    assert.equal(media.length,4)
    for(const [n,part] of media.entries()) {
      const jpeg=Buffer.from(part.image_url.url.split(',')[1],'base64')
      const pixel=await sharp(jpeg).extract({left:12,top:12,width:1,height:1}).raw().toBuffer()
      const [r,g,b]=pixel
      const color=Math.min(r,g,b)>220?'white':r>220?'red':b>220?'blue':g>110?'green':'unknown'
      assert.equal(color,colors[n])
    }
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
}

const timeout=process.argv[3]==='--image-quality-timeout'
assert.deepEqual(process.argv.slice(2),['--isolated',timeout?'--image-quality-timeout':'--image-quality'])
const a=createStore(BindingSlot.A),b=createStore(BindingSlot.B)
try {
  const fixtures=await Promise.all([fixture(a,true),fixture(b,false)])
  await Promise.all(fixtures.map(verify))
  console.log('PASS 双账号质检并发领取、三图顺序与成品隔离、用量结算、超时不重发、异常协议和文件保护，真实外发 0 次。')
  if(timeout) {
    let calls=0
    for(const f of fixtures) await f.interrupt()
    const next=(f:typeof fixtures[number])=>qualityNext(f.store,key,f.root,async()=>{calls++; throw Error()})
    for(const f of fixtures) assert.equal(await next(f),false)
    await wait(91_000)
    for(const f of fixtures) {
      assert.equal(await next(f),true)
      await f.inspect(5,50,30,null)
      assert.equal(await next(f),false)
    }
    assert.equal(calls,0)
    console.log('PASS 双账号中断后实际等待 91 秒，超时只结束原质检，保留未确认用量，未重发。')
  }
} finally {
  await Promise.all([a.close(),b.close()])
}
