import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { archiveBytes, isAsset, pngLimits, type Asset } from '../../packages/contracts/assets.ts'
import { taskIdPattern } from '../../packages/contracts/image.ts'
import { image, publish } from './assets.ts'
import { sha256 } from './image-builder.ts'

export interface ResultFile {bytes:Buffer; width:number; height:number; sha256:string}

/** 一个任务一个不可覆盖的落点。文件名独立于远端 URL 和文件名，素材编号仍需员工范围限定。 */
function identity(taskId:string) {
  if(!taskIdPattern.test(taskId)) throw Error('任务标识错误')
  const hash=sha256('pilot-image-v1/'+taskId)
  const publicId=[hash.slice(0,8),hash.slice(8,12),'5'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-')
  const assetId=String(100_000_000_000+parseInt(hash.slice(32,44),16)%900_000_000_000)
  return {assetId,publicId}
}
async function validate(file:ResultFile,task:string) {
  const {bytes,width,height,sha256:hash}=file
  const asset:Asset={...identity(task),width,height,sha256:hash,byteSize:bytes.length}
  if(!isAsset(asset)||sha256(bytes)!==hash) throw Error('文件信息不符')
  const png=sharp(bytes,{failOn:'warning',limitInputPixels:pngLimits.pixels}).timeout({seconds:5})
  const meta=await png.metadata()
  if(meta.format!=='png'||meta.width!==width||meta.height!==height||(meta.pages??1)!==1) throw Error('成品格式不符')
  await png.raw().toBuffer()
  return asset
}

/** 落盘成功后索引事务可能中断。重启只读同一任务的完整文件，不覆盖、不重新生成。 */
export async function existingImage(root:string,task:string) {
  const {publicId}=identity(task)
  const file=await open(join(root,publicId+'.png'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    .catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT') throw e})
  if(!file) return
  try {
    const stat=await file.stat()
    if(!stat.isFile()||stat.nlink!==1||stat.size<45||stat.size>archiveBytes||(stat.mode&0o077)!==0)
      throw Error('归档文件不安全')
    const bytes=Buffer.alloc(stat.size)
    if((await file.read(bytes)).bytesRead!==stat.size) throw Error('归档读取不完整')
    const asset=await validate({bytes,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha256:sha256(bytes)},task)
    await image(root,asset,'download')
    return asset
  } finally { await file.close() }
}
export async function archive(root:string,task:string,file:ResultFile) {
  const asset=await validate(file,task)
  await publish(root,asset,file.bytes,async()=>{})
  await image(root,asset,'download')
  return asset
}
