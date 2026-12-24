import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,realpath,rm,symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import sharp from 'sharp'
import {archive,existingImage} from '../../apps/gateway/image-archive.ts'
import {sha256} from '../../apps/gateway/image-builder.ts'

test('已落盘文件可恢复，不覆盖、不跟随链接、不接受损坏成品',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'pilot-image-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const task=randomUUID()
  const bytes=await sharp({create:{width:32,height:48,channels:3,background:'#00778e'}}).png().toBuffer()
  const file={bytes,width:32,height:48,sha256:sha256(bytes)}
  assert.equal(await existingImage(root,task),undefined)
  await assert.rejects(archive(root,task,{...file,width:30}))
  await assert.rejects(archive(root,task,{...file,sha256:'1'.repeat(64)}))
  const asset=await archive(root,task,file)
  assert.deepEqual(await existingImage(root,task),asset)
  await assert.rejects(archive(root,task,file))
  assert.deepEqual(await existingImage(root,task),asset)
  const path=join(root,asset.publicId+'.png')
  await rm(path)
  await symlink('unused',path)
  await assert.rejects(existingImage(root,task))
  await assert.rejects(existingImage(root,'../x'))
})
