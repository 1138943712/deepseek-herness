import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {consumed,permitted,readPolicy,seal} from '../../apps/gateway/image-policy.ts'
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
