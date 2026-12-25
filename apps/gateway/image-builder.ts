import { createHash } from 'node:crypto'
import { imageModel, ImageTemplate, isImageInput, type ImageInput, type ImageRequest } from '../../packages/contracts/image.ts'
import { parseImageCommand } from '../../packages/contracts/image-intent.ts'
import { analyze, relevant, validateEdit, type Scope } from '../../packages/contracts/memory-rules.ts'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import type { Memory, Reference } from '../../packages/contracts/memory.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { Rejected } from './store.ts'

export const sha256=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex')
export function inputDigest(input:ImageInput,version:string|null) {
  return sha256(JSON.stringify([1,input.instruction,input.inputTypeCode,input.referenceAssetIds,version,input.outputIndex]))
}
export function imageScope(text:string,context:Partial<Scope>={}) {
  // “换个背景”只指定动作。明确颜色及白底要求仍覆盖背景偏好。
  const scope = analyze(text.replace(/换(?:个|一个)?背景(?=[，,]?(?:生成|制作|画))/gu,''),context)
  // 此处只处理已登记的生图任务，口语绘画指令也能召回适用的生图偏好。
  return {...scope, image:true}
}
type Preference=Pick<Memory,'statusCode'|'topicCode'|'kindCode'|'ruleText'|keyof Scope|keyof Reference>
export interface ImagePlan {
  request: ImageRequest
  refs: Reference[]
  templateVersion: number
  digest: string
}

/** 只合并已验权输入。候选值二次核实词表、版本和场景，不能传出记忆摘录、素材编号或私有路径。 */
export function buildImage(input:ImageInput,rules:Preference[],reference?:Buffer,context:Partial<Scope>={}):ImagePlan {
  const prefix=input.referenceAssetIds.length?'【参考图 #'+input.referenceAssetIds[0]+'】':''
  const command=parseImageCommand(prefix+input.instruction)
  if(!isImageInput(input)||!command||command.intent.instruction!==input.instruction||
    (input.inputTypeCode===20)!==!!reference || reference && (!reference.length || reference.length>8*1024*1024)) {
    throw new Rejected(Reason.UnsupportedImageOptions)
  }
  const analysis=imageScope(input.instruction,context)
  if(analysis.skip) throw new Rejected(Reason.UnsupportedImageOptions)
  const seen=new Set<number>()
  const selected=rules.filter(rule=>{
    if(rule.statusCode!==MemoryStatus.Active || rule.kindCode===MemoryKind.Personal ||
      !relevant(rule,input.instruction,analysis) || seen.has(rule.topicCode) ||
      validateEdit(rule.topicCode,rule.ruleText)!==rule.ruleText) return false
    seen.add(rule.topicCode)
    return true
  })
  if(selected.length>9) throw new Rejected(Reason.UnsupportedImageOptions)
  const product = command.product || !!analysis.scope.category && command.name.endsWith(analysis.scope.category)
  const templateVersion = product ? ImageTemplate.Product : ImageTemplate.General
  const facts=reference?'仅参考所附实物。保留原商品的颜色、轮廓、比例和把手开口形状，禁止增加配件或改变商品。':'只呈现指定商品，保持真实比例和自然材质。'
  const style=selected.map(x=>x.ruleText)
  if(product && !seen.has(MemoryTopic.Light) && !analysis.overrides.includes(MemoryTopic.Light)) style.push('柔和棚拍光线')
  const opening=product ? '一张方形电商商品摄影作品。'+facts+'无水印、无文字、无边框，不拼图。' : '一张方形图片。'
  const prompt=[opening,'本次画面要求为'+command.description+'。',
    style.length?'在符合以上要求的前提下采用'+style.join('、')+'。':''].join('')
  const request:ImageRequest={model:imageModel,prompt,aspectRatio:'1:1',...(reference?{reference}:{})}
  const refs=selected.map(({memoryId,versionNo})=>({memoryId,versionNo}))
  return {request,refs,templateVersion,digest:sha256(JSON.stringify([templateVersion,imageModel,prompt,request.aspectRatio,reference?sha256(reference):null]))}
}
