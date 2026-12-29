import { createHash } from 'node:crypto'
import { imageModel, ImageTemplate, isImageInput, type ImageInput, type ImageRequest } from '../../packages/contracts/image.ts'
import { archiveBytes } from '../../packages/contracts/assets.ts'
import { parseImageCommand } from '../../packages/contracts/image-intent.ts'
import { analyze, relevant, validateEdit, type Scope } from '../../packages/contracts/memory-rules.ts'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import type { Memory, Reference } from '../../packages/contracts/memory.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { Rejected } from './store.ts'
import { posterCopy } from './image-copy.ts'
import { routedInput } from './image-intent.ts'
import { referencePrefix } from './reference-plan.ts'

export const sha256=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex')
export function inputDigest(input:ImageInput,version:string|string[]|null,routed=false) {
  // 方图单参考保持版本 1/2 的原始字节序。多参考或非方图用 3/4，绑定每个文件的顺序和版本。
  const versions=Array.isArray(version)?version:version===null?[]:[version]
  if((Array.isArray(version) || input.referenceAssetIds.length>1) &&
    (versions.length!==input.referenceAssetIds.length || [...versions].some(v=>typeof v!=='string' || !v)))
    throw new Rejected(Reason.InvalidAsset)
  const {instruction,inputTypeCode,referenceAssetIds,outputIndex,aspectRatio='1:1'}=input
  const extended=aspectRatio!=='1:1' || versions.length>1
  return sha256(JSON.stringify(extended
    ? [routed?4:3,instruction,inputTypeCode,referenceAssetIds,versions,outputIndex,aspectRatio]
    : [routed?2:1,instruction,inputTypeCode,referenceAssetIds,versions[0]??null,outputIndex]))
}
export function imageScope(text:string,context:Partial<Scope>={},routedReference?:string) {
  // “换个背景生成主图”未指定背景时可沿用本人偏好，明确颜色及白底仍优先。
  const remaining=text.replace(/换(?:个|一个)?背景(?=[，,]?(?:生成|制作|画))/gu,'')
  const backgroundEdit=remaining!==text
  const scope=analyze(posterCopy(remaining).control,context)
  const original=/按原样|原样生成|(?:不要|别|不用|无需|不做)(?:优化|扩写|自由发挥|发挥)|不要加(?:任何|其他|额外)|只按原文/u.test(text)
    || /\b(?:as[ -]is|(?:do not|don['’]t) (?:expand|enhance|rewrite|embellish))\b/iu.test(text)
  // 对话中明确用所选参考图新建作品时，沿用快捷入口的构造规则。其余参考图按编辑处理。
  const localEdit=backgroundEdit || !!routedReference && !parseImageCommand('【参考图 #'+routedReference+'】'+text)
  // 召回计次和最终构造共用过滤条件。局部修改不套用其他风格，同款失真提醒仍可用。
  const overrides=new Set(scope.overrides)
  if(localEdit) {
    for(const topic of [MemoryTopic.Light,MemoryTopic.Composition,MemoryTopic.Props,MemoryTopic.Tone,MemoryTopic.TextArea])
      overrides.add(topic)
    if(!backgroundEdit) overrides.add(MemoryTopic.Background)
  }
  if(/逆光|背光|顶光|顺光|阳光|日光|窗光|棚拍|随手拍|抓拍/u.test(text)) overrides.add(MemoryTopic.Light)
  return {...scope,overrides:[...overrides],image:!original,localEdit,preserve:original || localEdit}
}
type Preference=Pick<Memory,'statusCode'|'topicCode'|'kindCode'|'ruleText'|keyof Scope|keyof Reference>
export interface ImagePlan {
  request: ImageRequest
  brief: {description:string; preferences:string[]; product:boolean; reference:boolean; preserve:boolean; creative:boolean;
    observation?:string}
  refs: Reference[]
  templateVersion: number
  digest: string
}

function requestDigest(templateVersion:number,request:ImageRequest) {
  const {model,prompt,aspectRatio,reference,additionalReferences}=request
  const version=reference ? additionalReferences ? [reference,...additionalReferences].map(sha256) : sha256(reference) : null
  return sha256(JSON.stringify([templateVersion,model,prompt,aspectRatio,version]))
}
function withPrompt(plan:ImagePlan,prompt:string):ImagePlan {
  if(prompt.length>4096) throw new Rejected(Reason.UnsupportedImageOptions)
  const request={...plan.request,prompt}
  return {...plan,request,digest:requestDigest(plan.templateVersion,request)}
}

/** 原图观察仅辅助定位。用户明确修改的特征优先，观察结果不参与记忆召回和权限判断。 */
export function describeReference(plan:ImagePlan,observation:string):ImagePlan {
  if (!plan.request.reference || !observation) throw new Rejected(Reason.InvalidAsset)
  const prompt='原图识别信息（仅供定位，以原图和本次修改要求为准）「'+observation+'」。'+plan.request.prompt
  return {...withPrompt(plan,prompt),brief:{...plan.brief,observation}}
}

/** 补充画面细节时保留已核实的要求、记忆和素材，最终摘要绑定实际发送的完整参数。 */
export function refineImage(plan:ImagePlan,detail:string):ImagePlan {
  if(plan.brief.preserve || !detail) return plan
  return withPrompt(plan,plan.request.prompt+detail)
}

// 只控制扩写幅度。描述已分成多项要求或明确追求随拍感时，不再替用户补场景。
function refinementMode(description:string,preserve:boolean) {
  const text=description.replace(/\s/gu,'')
  const restrained=/随手拍|抓拍|极简|简单一?[点些]|自然一?点|别(?:用|做|加|太|过|给|改|摆|刻意)|不要|不用|不必|不加|不想|无需|避免/u.test(text)
    || /\b(?:candid|minimalist|keep it simple|without|avoid|do not|don['’]t)\b/iu.test(description)
  const creative=!preserve && !restrained && (/自由发挥|尽情发挥|大胆创作|放开想象|你来设计/u.test(text)
    || /\b(?:surprise me|creative freedom|use your imagination)\b/iu.test(description))
  const complete=text.length>=100 || text.split(/[，,。；;！？!?]/u).filter(Boolean).length>=4
  return {creative,preserve:preserve || !creative && (restrained || complete)}
}

// 只决定内容模板，不参与生图授权。两种入口都不能仅凭“场景图”或被否定的用途套用商品约束。
function productRequest(text:string) {
  const compact=text.replace(/\s/gu,'')
  const excluded=/(?:别|不要|不用|无需|不是|不|非)(?:做成|画成|像|用|做)?(?:电商)?$/u
  for(const match of compact.matchAll(/主图|展示图|白底图|(?:商品|产品)(?:场景图|图|摄影)/gu)) {
    if(!excluded.test(compact.slice(0,match.index))) return true
  }
  return false
}

/** 只合并已验权输入。候选值二次核实词表、版本和场景，不能传出记忆摘录、素材编号或私有路径。 */
export function buildImage(input:ImageInput,rules:Preference[],files?:Buffer|Buffer[],context:Partial<Scope>={},routed=false):ImagePlan {
  if(!isImageInput(input)) throw new Rejected(Reason.UnsupportedImageOptions)
  const references=Array.isArray(files)?files:files===undefined?[]:[files]
  if(references.length!==input.referenceAssetIds.length || [...references].some(file=>
    !Buffer.isBuffer(file) || !file.length || file.length>archiveBytes)) throw new Rejected(Reason.UnsupportedImageOptions)
  const [reference,...additionalReferences]=references
  const prefix=input.referenceAssetIds.length?'【参考图 #'+input.referenceAssetIds[0]+'】':''
  const command = routed
    ? routedInput(input) && {intent:input,description:input.instruction}
    : references.length<=1 && parseImageCommand(prefix+input.instruction)
  if(!command||command.intent.instruction!==input.instruction) {
    throw new Rejected(Reason.UnsupportedImageOptions)
  }
  const analysis=imageScope(input.instruction,context,routed?input.referenceAssetIds[0]:undefined)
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
  const product = productRequest(input.instruction)
  const templateVersion = product || reference ? ImageTemplate.Product : ImageTemplate.General
  const facts=reference?'以所附实物为准，保留商品的颜色、轮廓、比例和结构，不增加配件。':'保持商品的真实比例，不虚构商品属性或配件。'
  const style=selected.map(x=>x.ruleText)
  const description=command.description
  const brief={description,preferences:style,product,reference:!!reference,...refinementMode(description,analysis.preserve)}
  const aspectRatio=input.aspectRatio??'1:1'
  const format=aspectRatio==='1:1'?'方形':'宽高比为'+aspectRatio+'的'
  const order=additionalReferences.length?'按上传顺序依次对应图一、图二'+(references.length===3?'、图三':'')+'。':''
  // 仅选择内容模板。原图权限、来源与张数已经在登记时核实，前缀不能授权任何动作。
  const opening=reference && routed && description.startsWith(referencePrefix)
    ? order+'按本次要求分别使用参考图。除明确要求改动的部分，保留主体外形、结构比例、颜色、Logo、图案和关键细节。'+
      '不要擅自新增标识、文字、功能或配件。保留未要求改变的画风，按要求调整场景和构图。只输出一张'+format+'图片。'
    : additionalReferences.length
    ? order+'按本次要求分别参考各图，保留未要求改变的主体和细节。只输出一张'+format+'图片。'
    : reference && (analysis.localEdit || !product) ? '基于所附图片进行局部修改，保留未要求改变的主体、构图和细节。只输出一张'+format+'图片。'
    : product ? '一张'+format+'商品图。'+facts+'不加未指定的文字。无水印、无边框，不拼图。' : '一张'+format+'图片。'
  const copy=posterCopy(description).values
  const prompt=[opening,copy.length?'引号内是画面上需逐字呈现的文字，保留原字、时间与标点，不要把引号印在画面上。':'',description,/[。！？.!?]$/u.test(description)?'':'。',
    style.length?'不与上述要求冲突时采用'+style.join('、')+'。':''].join('')
  const request:ImageRequest={model:imageModel,prompt,aspectRatio,...(reference?{reference}:{}),
    ...(additionalReferences.length?{additionalReferences}:{})}
  const refs=selected.map(({memoryId,versionNo})=>({memoryId,versionNo}))
  return {request,brief,refs,templateVersion,digest:requestDigest(templateVersion,request)}
}
