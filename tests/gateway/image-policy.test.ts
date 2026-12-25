import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {consumed,permitted,readPolicy,seal,sealSelf,selfBatch} from '../../apps/gateway/image-policy.ts'
import type {ImageInput} from '../../packages/contracts/image.ts'

test('仅同一批次 R01 和 R02 指定的指令及素材可占名额，模拟授权不可外发',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'image-pilot-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'sample')
  const version='9'.repeat(64)
  const config='GRSAI_API_KEY="fixture"\nGRSAI_MODEL=gpt-image-2.6\nGRSAI_REFERENCE_SHA256='+version+'\nGRSAI_SUBMIT_ENABLED='
  const a:ImageInput={sourceMessageId:'m',sessionId:'s',outputIndex:1,inputTypeCode:10,
    instruction:'生成一张白色水杯主图',referenceAssetIds:[]}
  const b:ImageInput={...a,inputTypeCode:20,referenceAssetIds:['8412'],instruction:'保留杯身颜色和把手形状，换个背景生成一张主图'}
  await writeFile(file,config+'false')
  assert.equal(permitted('101',a,null,readPolicy(file)),false)
  await writeFile(file,config+'true')
  const policy=readPolicy(file)
  assert.equal(policy.node,'grsaiapi.com')
  await writeFile(file,config+'true\nGRSAI_NODE=grsai.dakka.com.cn\n')
  assert.equal(readPolicy(file).node,'grsai.dakka.com.cn')
  await writeFile(file,config+'true\nGRSAI_NODE=example.invalid\n')
  assert.throws(()=>readPolicy(file))
  assert.ok(permitted('101',a,null,policy))
  assert.ok(permitted('102',b,version,policy))
  assert.equal(permitted('102',a,null,policy),false)
  assert.equal(permitted('101',{...a,instruction:'生成一张水杯主图'},null,policy),false)
  assert.equal(permitted('102',b,'8'.repeat(64),policy),false)
  await writeFile(file,config.replace('2.6','2.5')+'true')
  assert.throws(()=>readPolicy(file))
  const use=()=>seal('101','t','m','a','d',dir)
  assert.equal((await Promise.allSettled([use(),use()])).filter(x=>x.status==='fulfilled').length,1)
  assert.equal(consumed('101',dir),true)
  assert.equal(consumed('102',dir),false)
  await assert.rejects(use())
})

test('自助模式需独立启用，两账号可文生图或显式选择本人素材，新凭据逐单独占且不改验收账本',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'image-self-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'sample')
  const config='GRSAI_API_KEY="fixture"\nGRSAI_MODEL=gpt-image-2.6\nGRSAI_SELF_SERVICE_ENABLED=true\nGRSAI_SUBMIT_ENABLED='
  const a:ImageInput={sourceMessageId:'m',sessionId:'s',outputIndex:1,inputTypeCode:10,
    instruction:'生成一张银色保温杯主图',referenceAssetIds:[]}
  const b:ImageInput={...a,inputTypeCode:20,referenceAssetIds:['822'],instruction:'用这张图生成一张商品图'}
  await writeFile(file,config+'false')
  assert.equal(permitted('101',a,null,readPolicy(file)),false)
  await writeFile(file,config+'true')
  const policy=readPolicy(file)
  for(const employee of ['101','102']) {
    assert.ok(permitted(employee,a,null,policy))
    assert.ok(permitted(employee,b,'b'.repeat(64),policy))
    assert.ok(!permitted(employee,b,null,policy))
    assert.ok(!permitted(employee,{...a,instruction:'请润色生成一张银色保温杯主图'},null,policy))
    assert.ok(!permitted(employee,{...a,instruction:'生成三张白色水杯图'},null,policy))
  }
  assert.ok(!permitted('103',a,null,policy))
  await writeFile(file,config.replace('ENABLED=true','ENABLED=yes')+'true')
  assert.throws(()=>readPolicy(file))
  await seal('101','t','m','a','d',dir)
  const old=await readFile(join(dir,'R01'),'utf8')
  const task='a813cdea-67b6-4816-9be1-babf09dbff68'
  const once=()=>sealSelf(task,'m','a','d',dir)
  assert.equal((await Promise.allSettled([once(),once()])).filter(r=>r.status==='fulfilled').length,1)
  assert.equal(JSON.parse(await readFile(join(dir,'self-'+task),'utf8')).batch,selfBatch)
  assert.equal(await readFile(join(dir,'R01'),'utf8'),old)
  await assert.rejects(sealSelf('../R01','x','x','x',dir))
})
