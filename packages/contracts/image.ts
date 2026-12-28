import type { ImageEngineCode } from './image-engine.ts'
import { fields, memoryId, positive, type Reference } from './memory.ts'
import { isAspectRatio, maxReferences, type AspectRatio } from './image-options.ts'
import { portalUrl } from './session.ts'

/** 迁移 4 的状态字典。未知与失败分开，进行中的结果允许为空。 */
export const ImageStage = { Registered: 10, Submitting: 20, Checking: 30, Archiving: 40, Finished: 50 } as const
export const ImageResult = { Success: 10, Failed: 20, Unknown: 30 } as const
export const ImageInputType = { Text: 10, Reference: 20 } as const
export const ImageMode = { Mock: 10, Live: 20 } as const
/** 构造模板版本随每次提交记录。旧版商品图和参考图沿用原模板。 */
export const ImageTemplate = { Product: 1, General: 2 } as const
export const imageModel = 'gpt-image-2.6'
export const imagePath = '/api/v1/image-tasks'
export function taskReply(task: Pick<ImageTask,'taskId'|'inputTypeCode'|'executionModeCode'|'engineCode'>, slot = process.env.PILOT_SLOT) {
  const kind = task.inputTypeCode === ImageInputType.Reference ? '参考图生图' : '文生图'
  const mode = task.executionModeCode === ImageMode.Live ? '真实' : '模拟'
  const link = slot === 'a' || slot === 'b' ? portalUrl + '#image-' + task.taskId : ''
  const receipt = task.engineCode===20 ? '本地换背景任务已登记。' : mode + kind + '任务已登记。'
  return link ? '[' + receipt + '](' + link + ')' : receipt + '请打开顶部「生图」查看。'
}
export const taskIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const asset = /^[1-9]\d{0,11}$/u
/** 第一张是编辑和版本追溯的来源，附加参考图保持员工选择的顺序。 */
export type ImageRequest = {
  model: typeof imageModel; prompt: string; aspectRatio: AspectRatio
  reference?: Buffer; additionalReferences?: Buffer[]
}
export type MessageKey = { sessionId:string; sourceMessageId:string; outputIndex:1 }
export type ImageInput = MessageKey & {
  inputTypeCode:10|20; instruction:string; referenceAssetIds:string[]; aspectRatio?:AspectRatio
}
export interface ImageTask {
  taskId: string
  engineCode?: ImageEngineCode
  stageCode: 10|20|30|40|50
  resultCode: 10|20|30|null
  isReconciling: boolean
  archivePaused?: true
  reviewedAt?: string
  frozenAt: string|null
  failureCode: number|null
  assetId: string|null
  publicId: string|null
  createdAt: string
  executionModeCode: 10|20
  inputTypeCode: 10|20
  progress: number
  memoryRefs: Reference[]
  modelId: string
}

export interface ImageVersion {
  taskId: string
  assetId: string
  publicId: string
  versionNo: number
  parentVersionNo: number | null
  createdAt: string
  executionModeCode: 10 | 20
}

/** 同一份校验器会序列化到工作台中。按归档顺序倒序分页，游标指向本页最后一个任务。 */
export function isImageVersions(value: unknown): value is {items: ImageVersion[]; nextCursor: string | null} {
  function object(item: unknown): item is Record<string,unknown> {
    return !!item && typeof item === 'object' && !Array.isArray(item)
  }
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
  if (!object(value) || Object.keys(value).length !== 2 || !Array.isArray(value.items) || value.items.length > 20) return false
  let previous: number | undefined
  const tasks = new Set<string>()
  for (const item of value.items) {
    if (!object(item) || Object.keys(item).length !== 7) return false
    const {taskId, publicId, assetId, versionNo, parentVersionNo, createdAt, executionModeCode} = item
    if (typeof taskId !== 'string' || !uuid.test(taskId) || tasks.has(taskId)
      || typeof publicId !== 'string' || !uuid.test(publicId)
      || typeof assetId !== 'string' || !/^[1-9]\d{0,11}$/u.test(assetId)
      || typeof versionNo !== 'number' || !Number.isSafeInteger(versionNo) || versionNo < 1
      || previous !== undefined && versionNo !== previous - 1
      || parentVersionNo !== null && (typeof parentVersionNo !== 'number' || !Number.isSafeInteger(parentVersionNo)
        || parentVersionNo < 1 || parentVersionNo >= versionNo)
      || typeof createdAt !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/u.test(createdAt) || !Number.isFinite(Date.parse(createdAt))
      || (executionModeCode !== 10 && executionModeCode !== 20)) return false
    tasks.add(taskId)
    previous = versionNo
  }
  return value.nextCursor === null || value.items.length === 20 && value.nextCursor === value.items.at(-1).taskId
}

function identifier(x:unknown) {
  return typeof x==='string' && x.length>0 && x.length<=256 && !/[\p{Cc}]/u.test(x)
}
export function isImageInput(x:unknown): x is ImageInput {
  const keys=['sessionId','sourceMessageId','outputIndex','inputTypeCode','instruction','referenceAssetIds']
  return (fields(x,keys) || fields(x,[...keys,'aspectRatio']))
    && (x.aspectRatio===undefined || isAspectRatio(x.aspectRatio))
    && identifier(x.sessionId) && identifier(x.sourceMessageId) && x.outputIndex===1
    && typeof x.instruction==='string' && !!x.instruction.trim() && x.instruction.length<=1000
    && !/[\p{Cc}]/u.test(x.instruction) && Array.isArray(x.referenceAssetIds)
    && (x.inputTypeCode===10 && !x.referenceAssetIds.length || x.inputTypeCode===20
      && x.referenceAssetIds.length>=1 && x.referenceAssetIds.length<=maxReferences
      && new Set(x.referenceAssetIds).size===x.referenceAssetIds.length
      && [...x.referenceAssetIds].every(id=>typeof id==='string' && asset.test(id)))
}
export function lookupKey(params:URLSearchParams):MessageKey|undefined {
  const sessionId=params.get('sessionId'),sourceMessageId=params.get('sourceMessageId')
  if(params.size===3 && sessionId && identifier(sessionId) && sourceMessageId && identifier(sourceMessageId)
    && params.get('outputIndex')==='1') return {sessionId,sourceMessageId,outputIndex:1}
}
function timestamp(x:unknown): x is string {
  return typeof x==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(x) && Number.isFinite(Date.parse(x))
}
export function isImageTask(x:unknown):x is ImageTask {
  const keys=['taskId','stageCode','resultCode','isReconciling','frozenAt','failureCode','assetId','publicId',
    'createdAt','executionModeCode','inputTypeCode','progress','memoryRefs','modelId']
  if (x && typeof x==='object' && Object.hasOwn(x,'engineCode')) keys.push('engineCode')
  if (!fields(x,keys) && !fields(x,[...keys,'reviewedAt']) && !fields(x,[...keys,'archivePaused'])) return false
  const {stageCode:s,resultCode:r}=x
  return typeof x.taskId==='string' && taskIdPattern.test(x.taskId) && timestamp(x.createdAt)
    && (!Object.hasOwn(x,'engineCode') || x.engineCode===10 || x.engineCode===20 && x.executionModeCode===20
      && x.inputTypeCode===20 && (s===10 || s===50))
    && (x.frozenAt===null || s===10 && timestamp(x.frozenAt))
    && (s===50 ? r===10 || r===20 : s===30 ? r===null || r===30 : (s===10||s===20||s===40) && r===null)
    && (r===10 ? typeof x.assetId==='string' && asset.test(x.assetId) && typeof x.publicId==='string'
      && taskIdPattern.test(x.publicId) : x.assetId===null && x.publicId===null)
    && (r===20 ? positive(x.failureCode) : x.failureCode===null)
    && typeof x.isReconciling==='boolean' && (!x.isReconciling || s===30)
    && (!Object.hasOwn(x,'archivePaused') || x.archivePaused===true && s===40 && r===null)
    && (!Object.hasOwn(x,'reviewedAt') || s===30 && r===30 && !x.isReconciling && x.executionModeCode===20
      && timestamp(x.reviewedAt) && Date.parse(x.reviewedAt)>=Date.parse(x.createdAt))
    && (x.executionModeCode===10 || x.executionModeCode===20) && (x.inputTypeCode===10 || x.inputTypeCode===20)
    && typeof x.progress==='number' && Number.isInteger(x.progress) && x.progress>=0 && x.progress<=100
    && x.modelId===imageModel && Array.isArray(x.memoryRefs) && x.memoryRefs.length<=9
    && x.memoryRefs.every(ref=>fields(ref,['memoryId','versionNo']) && memoryId(ref.memoryId) && positive(ref.versionNo))
}
