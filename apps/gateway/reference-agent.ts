import type { Turn } from './chat-service.ts'
import type { ImageApi } from './image-api.ts'
import { imageDecision, imageOrdinal, selectImage, type Candidate } from './image-intent.ts'
import { referencePlan } from './reference-plan.ts'

export const referenceTemplateVersion=33
export const referenceHelp='本次没有提交。请选好参考图，说明需要几张、分别处理还是合成。每次最多生成 5 张，例如「参考这张图裂变两张」或「每件商品各做一张场景图」。'
export const referenceTool='generate_from_reference'
export const referenceDescription='基于指定参考图生成变化版本、按商品分别出图或融合多图。仅确认本轮是否立即生成，不能更换素材或改动数量。'

export function referenceInstructions(count:number) {
  return [
    '你是以图生图 Agent。工作区已提供 '+count+' 张可定位的参考图。只判断用户本轮是否要求实际产出图片。',
    '只调用一次 '+referenceTool+'，唯一参数 decision。明确要求现在出图时选 generate。裂变指保留主体制作不同版本，“参考这个图裂变其他的图”是明确出图。分别生成、场景变化、合成一张、按清单处理都可立即生成。',
    '仅分析、咨询、讨论做法、示例、否定、暂缓、假设或指令有矛盾时选 clarify。禁止返回正文。不要推测图片内容，数量与素材由工作区锁定。',
  ].join('\n')
}

export function plannedReference({text,selected,additional}:Pick<Turn,'text'|'selected'|'additional'>) {
  return referencePlan(text,selected?1+(additional?.length??0):0)
}

/** 只有工作区的当前消息可以发起新单。会话图片只在本地定位，意图模型看不到历史、文件、编号或长期偏好。 */
export function referenceAgent(images:ImageApi,turn:Turn,snapshot:Candidate[]) {
  const {text,source,binding,selected,previousEventKey}=turn
  const plan=plannedReference(turn)
  const activeEvent=turn.omitHistory && !plan ? undefined : previousEventKey
  function preflight() {
    if(!plan) return
    if(plan==='clarify' || !source || turn.lease || turn.resumed || turn.task || turn.refs.length ||
      turn.recoveryVersion!==3 || !turn.policy || turn.policy.maxSteps<2 || turn.taskData || turn.sources?.length ||
      turn.prior || (!selected && turn.additional?.length)) return referenceHelp
    if(!selected) {
      const target=selectImage(text,snapshot,activeEvent)
      // “这个图”只沿用紧邻的作品。换话题、过期或已分成多张时需要重新点选。
      const explicit=imageOrdinal(text) || /上(?:一)?张|上图|刚才那张|最新一张|最后一张/u.test(text)
      if(typeof target==='string' || !explicit && (!activeEvent || target.eventKey!==activeEvent)) return '本次没有提交。请点「＋ 参考图」上传原图，或在目标图片上点「继续编辑」后再说明要求。'
    }
  }

  let used=false
  async function execute(tool:'edit_image'|typeof referenceTool,signal:AbortSignal) {
    if(used || !source || turn.lease || turn.resumed || turn.task) throw Error('以图生图工具不可用')
    used=true
    signal.throwIfAborted()
    if(tool===referenceTool) {
      const notice=preflight()
      if(notice || !plan || plan==='clarify') return notice??referenceHelp
      return images.fromReference(binding,source,text,plan,snapshot,signal,selected,activeEvent,turn)
    }
    // 旧单图编辑继续使用原指纹与本地纯色处理。批量请求不能降为单图编辑。
    const decision=!plan && imageDecision({action:'edit',description:text.trim()},text)
    if(!decision) return referenceHelp
    return images.fromChat(binding,source,text,decision,snapshot,signal,selected,activeEvent,turn)
  }
  return {preflight,execute}
}
