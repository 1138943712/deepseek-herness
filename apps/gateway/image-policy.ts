import { existsSync, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { ImageMode, imageModel, type ImageInput } from '../../packages/contracts/image.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { Rejected } from './store.ts'
import { sha256 } from './image-builder.ts'

export interface ImagePolicy {
  mode:10|20
  key?:string
  reference?:string
}
export function readPolicy(path='/run/secrets/grsai'):ImagePolicy {
  const config=readFileSync(path,'utf8')
  const env=parseEnv(config)
  const switchValue=env.GRSAI_SUBMIT_ENABLED
  const key=env.GRSAI_API_KEY
  const reference=env.GRSAI_REFERENCE_SHA256
  if(config.length>8192 || !['true','false'].includes(switchValue??'') || env.GRSAI_MODEL!==imageModel ||
    key && !/^[a-zA-Z0-9._-]{1,512}$/.test(key) || reference && !/^[a-f0-9]{64}$/.test(reference) ||
    switchValue==='true' && (!key || !reference)) throw new Rejected(Reason.LimitUnavailable)
  return {mode:switchValue==='true'?ImageMode.Live:ImageMode.Mock,key,reference}
}
export const account=(key:string)=>'grsai-v1-'+sha256(key)
export const node='grsaiapi.com'
export const batch='b74e82d1-358d-48ec-918e-923b7e246a70'
const ledger='/opt/image-ledger'
function slot(employee:string) {
  if(employee==='101') return 'R01'
  if(employee==='102') return 'R02'
  throw new Rejected(Reason.Forbidden)
}
export function permitted(employee:string,input:ImageInput,version:string|null,policy:ImagePolicy) {
  if(policy.mode!==ImageMode.Live || !policy.key) return false
  if(employee==='101') return input.inputTypeCode===10 && input.instruction==='生成一张白色水杯主图' &&
    input.referenceAssetIds.length===0 && version===null
  return employee==='102' && input.inputTypeCode===20 && input.referenceAssetIds.length===1 &&
    input.referenceAssetIds[0]==='8412' && input.instruction==='保留杯身颜色和把手形状，换个背景生成一张主图' &&
    !!version && policy.reference===version
}
export function assetContext(employee:string,version:string|null,policy:ImagePolicy) {
  return employee==='102' && version && version===policy.reference ? {category:'水杯'} : {}
}
export function consumed(employee:string,dir=ledger) {
  return existsSync(join(dir,slot(employee)))
}
/** 试点的第二道限发记录位于数据库备份以外的独立持久卷。不能覆盖、回收或以换批次重置。 */
export async function seal(employee:string,task:string,event:string,attempt:string,request:string,dir=ledger) {
  const name=slot(employee)
  const file=await open(join(dir,name),'wx',0o600)
  try {
    await file.writeFile(JSON.stringify({batch,name,task,event,attempt,request,model:imageModel}))
    await file.sync()
  } finally {await file.close()}
  const folder=await open(dir,'r')
  try {await folder.sync()} finally {await folder.close()}
}
