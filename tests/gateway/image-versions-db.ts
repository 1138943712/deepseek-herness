/** sh scripts/test-image-runtime.sh --image-versions。仅使用专用隔离库、模拟回执和临时 PNG。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import sharp from 'sharp'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { sha256 } from '../../apps/gateway/image-builder.ts'
import { readPolicy } from '../../apps/gateway/image-policy.ts'
import { runNext } from '../../apps/gateway/image-runner.ts'
import { digest, memoryStore } from '../../apps/gateway/memory-store.ts'
import { createStore, type Store } from '../../apps/gateway/store.ts'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { ImageMode, imagePath, isImageTask, isImageVersions } from '../../packages/contracts/image.ts'
import { explicitReference } from '../../packages/contracts/image-intent.ts'
import { fields } from '../../packages/contracts/memory.ts'

async function fixture(store: Store, sessionId: string) {
  const binding = await store.current()
  assert.ok(binding)
  const who = binding
  const isolated = await store.transaction(who,db => db.query(
    "SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok"))
  assert.equal(isolated.rows[0].ok,true)
  let wakes = 0, submissions = 0
  const api = imageApi(store,()=>{ wakes++ })
  const server = createServer((req,res) => {
    api.handle(req,res,new URL(req.url ?? '/', 'http://localhost'),who).catch(()=>res.destroy())
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:'+address.port+imagePath
  async function read(path:string,code:number=200) {
    const response = await fetch(base+path,{signal:AbortSignal.timeout(5000)})
    assert.equal(response.status,code===200 ? 200 : Math.floor(code/100))
    assert.ok(response.headers.get('x-request-id'))
    const body:unknown = await response.json()
    assert.ok(fields(body,['code','data','message']))
    assert.equal(body.code,code)
    if (code !== 200) assert.equal(body.data,null)
    return body.data
  }
  const root = await mkdtemp('/tmp/versions-')
  const mock = {
    async submit() {
      submissions++
      return {id:randomUUID(),status:'running' as const,progress:0,credits:null,cost:null,url:null}
    },
    async query(id:string) {
      return {id,status:'succeeded' as const,progress:100,credits:null,cost:null,url:id}
    },
    async download() {
      const width=32, height=32
      const bytes=await sharp({create:{width,height,channels:3,background:'#78ceca'}}).png().toBuffer()
      return {width,height,bytes,sha256:sha256(bytes)}
    },
  }
  const step = () => runNext(store,{root,policy:readPolicy,mock})
  const candidates = (text:string,session=sessionId) => store.transaction(who,
    db=>api.candidates(db,who,digest('chat',session),text))
  async function submit(raw:string,edit=true,session=sessionId,snapshot?:Awaited<ReturnType<typeof candidates>>) {
    const selected=explicitReference(raw)
    const text=selected?.instruction ?? raw
    const source = {sessionId:session,sourceMessageId:randomUUID(),outputIndex:1 as const}
    const event = {sessionKey:digest('chat',session),eventKey:digest('chat',session,source.sourceMessageId)}
    await store.transaction(who,db=>memoryStore(db,who.employeeId,randomUUID()).claim(event))
    const result = await api.fromChat(who,source,text,{action:edit?'edit':'create',description:text},
      snapshot ?? await candidates(text,session),new AbortController().signal,selected?.assetId)
    return {source,result}
  }
  async function generate(raw:string,edit=false,session=sessionId) {
    const {source,result}=await submit(raw,edit,session)
    assert.match(result,/任务已登记/u)
    const lookup = '/lookup?'+new URLSearchParams({sessionId:session,sourceMessageId:source.sourceMessageId,outputIndex:'1'})
    const pending = await read(lookup)
    assert.ok(isImageTask(pending))
    await read('/'+pending.taskId+'/versions',Reason.NotFound)
    assert.ok(await step())
    assert.ok(await step())
    const task = await read(lookup)
    assert.ok(isImageTask(task) && task.assetId)
    return {taskId:task.taskId,assetId:task.assetId}
  }
  return {
    read,generate,candidates,submit,
    close() { server.close() },
    verify(expected:number) { assert.deepEqual([wakes,submissions],[expected,expected]) },
  }
}

export async function checkImageVersions(first:Store,second:Store) {
  const policy=readPolicy()
  assert.ok(policy.mode === ImageMode.Mock && !policy.key)
  const session=randomUUID()
  const a=await fixture(first,session)
  const b=await fixture(second,session)
  try {
    const a1=await a.generate('画一幅山水画')
    const b1=await b.generate('画一只小猫')
    const a2=await a.generate('把第一张的背景换成海边',true)
    const a3=await a.generate('把第一版调亮',true)
    await b.generate('把第一张调暗',true)
    const versions='/'+a2.taskId+'/versions'
    const page=await a.read(versions)
    assert.ok(isImageVersions(page))
    assert.deepEqual(page.items.map(row=>[row.versionNo,row.parentVersionNo,row.assetId]),
      [[3,1,a3.assetId],[2,1,a2.assetId],[1,null,a1.assetId]])
    assert.deepEqual(await a.read('/'+a1.taskId+'/versions'),page)
    await b.read(versions,Reason.NotFound)
    await a.read('/'+b1.taskId+'/versions',Reason.NotFound)
    await a.read(versions+'?cursor='+b1.taskId,Reason.NotFound)
    await a.read(versions+'?cursor=invalid',Reason.InvalidField)
    await a.read(versions+'?cursor='+a1.taskId+'&cursor='+a2.taskId,Reason.InvalidField)
    assert.equal((await a.candidates('改第二张'))[0].assetId,a2.assetId)
    assert.equal((await b.candidates('改第一张'))[0].assetId,b1.assetId)
    assert.deepEqual(await b.candidates('改第三张'),[])
    assert.match((await b.submit('【参考图 #'+a1.assetId+'】换成蓝色背景')).result,/找不到该内容/u)
    assert.match((await b.submit('改第一张',true,session,await a.candidates('改第一张'))).result,/图片状态已变化/u)
    assert.match((await a.submit('【参考图 #'+a1.assetId+'】改第二版')).result,/只指定一种来源/u)
    assert.match((await a.submit('【参考图 #'+a1.assetId+'】【参考图 #'+a2.assetId+'】换成蓝色背景')).result,/没有生图或素材外发权限/u)
    const other=randomUUID()
    assert.deepEqual(await a.candidates('改第一张',other),[])
    const branch=await a.generate('【参考图 #'+a2.assetId+'】换成蓝色背景',true,other)
    assert.deepEqual(await a.candidates('改第二版',other),[])
    assert.equal((await a.candidates('改第四版',other))[0].assetId,branch.assetId)
    for (let n=5;n<=22;n++) await a.generate('把第二张背景改成白色',true)
    const latest=await a.read(versions)
    assert.ok(isImageVersions(latest) && latest.nextCursor)
    assert.equal(latest.items.length,20)
    assert.equal(latest.items[0].versionNo,22)
    assert.equal(latest.items[0].parentVersionNo,2)
    const earlier=await a.read(versions+'?cursor='+latest.nextCursor)
    assert.ok(isImageVersions(earlier))
    assert.deepEqual(earlier.items,page.items.slice(1))
    assert.equal(earlier.nextCursor,null)
    const unrelated=await a.generate('画一只小狗')
    await a.read(versions+'?cursor='+unrelated.taskId,Reason.NotFound)
    assert.deepEqual(await a.candidates('改第二版'),[])
    a.verify(23)
    b.verify(2)
    console.info('PASS 版本分支、双账号、跨会话选图、游标权限与 22 版分页。模拟生成 25 次，真实外发 0 次。')
  } finally {
    a.close()
    b.close()
  }
}

if (import.meta.main) {
  assert.equal(process.argv[2],'--isolated')
  const a=createStore(BindingSlot.A), b=createStore(BindingSlot.B)
  try {
    await checkImageVersions(a,b)
  } finally {
    await Promise.all([a.close(),b.close()])
  }
}
