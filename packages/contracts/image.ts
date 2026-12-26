import { fields, memoryId, positive, type Reference } from './memory.ts'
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
export function taskReply(task: Pick<ImageTask,'taskId'|'inputTypeCode'|'executionModeCode'>, slot = process.env.PILOT_SLOT) {
  const kind = task.inputTypeCode === ImageInputType.Reference ? '参考图生图' : '文生图'
  const mode = task.executionModeCode === ImageMode.Live ? '真实' : '模拟'
  const link = slot === 'a' || slot === 'b' ? portalUrl + '#image-' + task.taskId : ''
  const receipt = mode + kind + '任务已登记。'
  return link ? '[' + receipt + '](' + link + ')' : receipt + '请打开顶部「生图」查看。'
}
export const taskIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const asset = /^[1-9]\d{0,11}$/u
export type ImageRequest = { model: typeof imageModel; prompt: string; aspectRatio: '1:1'; reference?: Buffer }
export type MessageKey = { sessionId:string; sourceMessageId:string; outputIndex:1 }
export type ImageInput = MessageKey & { inputTypeCode:10|20; instruction:string; referenceAssetIds:string[] }
export interface ImageTask {
  taskId: string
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
function identifier(x:unknown) {
  return typeof x==='string' && x.length>0 && x.length<=256 && !/[\p{Cc}]/u.test(x)
}
export function isImageInput(x:unknown): x is ImageInput {
  return fields(x,['sessionId','sourceMessageId','outputIndex','inputTypeCode','instruction','referenceAssetIds'])
    && identifier(x.sessionId) && identifier(x.sourceMessageId) && x.outputIndex===1
    && typeof x.instruction==='string' && !!x.instruction.trim() && x.instruction.length<=1000
    && !/[\p{Cc}]/u.test(x.instruction) && Array.isArray(x.referenceAssetIds)
    && (x.inputTypeCode===10 && !x.referenceAssetIds.length || x.inputTypeCode===20 && x.referenceAssetIds.length===1
      && typeof x.referenceAssetIds[0]==='string' && asset.test(x.referenceAssetIds[0]))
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
  if (!fields(x,keys) && !fields(x,[...keys,'reviewedAt']) && !fields(x,[...keys,'archivePaused'])) return false
  const {stageCode:s,resultCode:r}=x
  return typeof x.taskId==='string' && taskIdPattern.test(x.taskId) && timestamp(x.createdAt)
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
