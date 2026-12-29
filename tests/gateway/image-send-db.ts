/** sh scripts/test-image-runtime.sh --image-send。只接入无外网的临时 PostgreSQL 与合成图片。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import sharp from 'sharp'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { imageUsageKey } from '../../apps/gateway/image-branch.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { chooseImage, selectImage } from '../../apps/gateway/image-intent.ts'
import { readPolicy } from '../../apps/gateway/image-policy.ts'
import { runImageBatch } from '../../apps/gateway/image-runner.ts'
import { imageReview } from '../../apps/gateway/image-usage.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { ImageMode, ImageResult, ImageStage, type ImageRequest, type MessageKey } from '../../packages/contracts/image.ts'

const source:MessageKey={sessionId:randomUUID(),sourceMessageId:randomUUID(),outputIndex:1}
const sessionKey=digest('chat',source.sessionId)
const eventKey=digest('chat',source.sessionId,source.sourceMessageId)
const signal=new AbortController().signal
process.env.PILOT_SLOT='a'

async function fixture(store:Store,blue:boolean) {
  const binding=await store.current()
  assert.ok(binding)
  const who=binding
  const {employeeId}=who
  await store.transaction(who,async db=>{
    const {rows}=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(rows[0].ok,true)
    assert.ok(await memoryStore(db,employeeId,randomUUID()).claim({sessionKey,eventKey}))
  })
  const root=await mkdtemp('/tmp/image-send-')
  let wakes=0
  const api=imageApi(store,()=>{wakes++})
  const color=blue?'蓝色':'红色'
  const prompts=['海浪','山间','小鸟','花园','花园'].map(item=>'生成一张'+color+item+'插画')
  const send=(items=prompts)=>api.fromBatch(who,source,items,signal)
  const tasks=()=>store.transaction(who,async db=>{
    const result=await db.query<{task_id:string;output_no:number;fingerprint:string;stage_code:number;result_code:number|null;output_asset_id:string|null}>(
      'SELECT task_id,output_no,fingerprint,stage_code,result_code,output_asset_id FROM app.image_task '+
      'WHERE employee_id=$1 AND session_key=$2 AND event_key=$3 ORDER BY output_no',[employeeId,sessionKey,eventKey])
    return result.rows
  })
  const candidates=(text:string)=>store.transaction(who,db=>api.candidates(db,who,sessionKey,text))
  async function register() {
    for(const group of [prompts.slice(0,1),[...prompts,prompts[0]],[prompts[0],'生成一张客户名单图片']])
      assert.match(await send(group),/核对生图参数/u)
    assert.match(await api.fromBatch(who,source,prompts,signal,{selected:'812'}),/核对生图参数/u)
    await assert.rejects(api.fromBatch(who,source,prompts,AbortSignal.abort()),{name:'AbortError'})
    assert.equal((await tasks()).length,0)
    const [first,duplicate]=await Promise.all([send(),send()])
    assert.equal(first,duplicate)
    const rows=await tasks()
    assert.deepEqual(rows.map(row=>row.output_no),[1,2,3,4,5])
    assert.equal(new Set(rows.map(row=>row.fingerprint)).size,5)
    const replies=first.split('\n\n')
    assert.equal(replies.length,5)
    for(const [i,reply] of replies.entries()) assert.ok(reply.includes(rows[i].task_id))
    const conflict=/其他参数/u
    assert.match(await send(prompts.slice(0,4)),conflict)
    assert.match(await send(prompts.toReversed()),conflict)
    assert.match(await api.fromChat(who,source,prompts[0],{action:'create',description:prompts[0]},[],signal),conflict)
    assert.equal(wakes,1)
    return rows.map(row=>row.task_id)
  }

  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const submitted:ImageRequest[]=[]
  let running=0,peak=0,optimizations=0,downloads=0
  const mock={
    async submit(input:ImageRequest) {
      submitted.push(input)
      peak=Math.max(peak,++running)
      if(running===3) entered.resolve()
      await release.promise
      running--
      if(blue && input.prompt.includes('海浪')) throw Error('模拟提交后丢失回执')
      return {id:randomUUID(),status:'running' as const,progress:0,credits:null,cost:null,url:null}
    },
    async query(id:string) {
      return {id,status:'succeeded' as const,progress:100,credits:null,cost:null,url:id}
    },
    async download() {
      downloads++
      const width=64,height=64
      const bytes=await sharp({create:{width,height,channels:3,background:blue?'blue':'red'}}).png().toBuffer()
      return {width,height,bytes,sha256:sha256(bytes)}
    },
  }
  const step=()=>runImageBatch(store,{root,policy:readPolicy,mock,chatKey:'fixture-only',async optimize() {
    optimizations++
    return {inputTokens:20,outputTokens:5,detail:''}
  }})
  async function run(foreign:string) {
    await assert.rejects(store.transaction(who,db=>imageReview(db,employeeId,foreign)),{code:Reason.NotFound})
    const first=step()
    const timeout=AbortSignal.timeout(10000)
    try {
      await Promise.race([entered.promise,first.then(()=>assert.fail('没有同时进入三个提交')),
        new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(timeout.reason),{once:true}))])
      // 同一员工第二个派发器不能抢走第 4、5 张，也不能重复提交在途任务。
      assert.equal(await step(),0)
      assert.equal((await tasks()).filter(row=>row.stage_code===ImageStage.Submitting).length,3)
    } finally { release.resolve();await first }
    assert.equal(peak,3)
    for(let i=0;i<6 && await step();i++) { /* 独立领取核对、归档或剩余新单 */ }
    assert.equal(await step(),0)
    assert.equal(submitted.length,5)
    assert.ok(submitted.every(item=>item.prompt.includes(color) && !item.prompt.includes(blue?'红色':'蓝色')))
    assert.equal(downloads,blue?4:5)
    assert.equal(optimizations,5)
    const rows=await tasks()
    for(const [n,row] of rows.entries()) {
      const missing=blue && n===0
      assert.equal(row.result_code,missing?ImageResult.Unknown:ImageResult.Success)
      assert.equal(row.stage_code,missing?ImageStage.Checking:ImageStage.Finished)
      const selected=await candidates('改第'+(n+1)+'张图')
      assert.deepEqual(selected.map(item=>item.assetId),missing?[]:[row.output_asset_id])
    }
    assert.equal(selectImage('再浅一点',await candidates('再浅一点'),eventKey),chooseImage)
    const keys=rows.map(row=>imageUsageKey('image-prompt',eventKey,row.output_no))
    const metered=await store.transaction(who,db=>db.query(`SELECT count(*)::int AS calls,
      sum(input_tokens+output_tokens)::int AS tokens FROM app.chat_usage
      WHERE employee_id=$1 AND event_key=ANY($2::text[]) AND status_code=20`,[employeeId,keys]))
    assert.deepEqual(metered.rows,[{calls:5,tokens:125}])
    await send()
    assert.equal(wakes,1)
    assert.equal(await step(),0)
    assert.equal(submitted.length,5)
  }
  return {register,run}
}

assert.deepEqual(process.argv.slice(2),['--isolated','--image-send'])
assert.ok(readPolicy().mode===ImageMode.Mock && !readPolicy().key)
const a=createStore(BindingSlot.A),b=createStore(BindingSlot.B)
try {
  const left=await fixture(a,true),right=await fixture(b,false)
  const [first,second]=await Promise.all([left.register(),right.register()])
  assert.equal(new Set([...first,...second]).size,10)
  await Promise.all([left.run(second[0]),right.run(first[0])])
  console.info('PASS 双账号同原消息各 5 图、每人峰值 3。10 次模拟优化及提交，9 次归档，1 笔未知未补发。重放、用量、序号与跨账号访问通过。真实外发 0 次。')
} finally {
  await Promise.all([a.close(),b.close()])
}
