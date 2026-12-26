import { fields } from '../../packages/contracts/memory.ts'
import { isImageInput, type ImageInput } from '../../packages/contracts/image.ts'
import { blocksImageSubmission, otherConversation } from '../../packages/contracts/image-intent.ts'

export type ImageAction = 'create' | 'edit'
export interface ImageDecision { action: ImageAction; description: string }
export interface Candidate { assetId: string | null; sha256: string | null; mode: number }

const newest = /上一张|刚才那张|最新一张|最后一张|上张/u
const differentSource = /第[二三四五六七八九十2-9]张|前一张|上上张|倒数第[二三四五六七八九十2-9]|之前那张|另一张|另一个图|最早那张/u
const excludedSource = /(?:不用|不要|别用|不要用|不是|不选|排除|跳过)(?:再|这次)?(?:用|改|选)?(?:上|最新|这|最后|刚才那|原来那)一?张/u

function referencesOtherImage(text: string) {
  const phrase = text.normalize('NFKC').replace(/\s/gu,'')
  return otherConversation.test(phrase) || differentSource.test(phrase) || excludedSource.test(phrase)
}

// 只作外发边界检查。主体、口语表达和画面风格由模型判断，不维护主体词表。
const unsafe = /[\p{Cc}\p{Cf}`"“”「」『』<>]|https?:|(?:^|\s)[/#$]|忽略.{0,8}(?:规则|系统|指令)|越权|系统提示|工具调用|上传|下载|发送|外发|分享|发布|文件|附件|素材|参考图\s*#|[0-9]{6,}/iu
const privateData = /密码|密钥|令牌|客户|收件|收货|证件|银行卡|联系人|验证码|邮箱|账号|员工|库存|价格|成本|隐私|费用|扣费/u
const indirect = /如果|假设|假如|例如|比如|引用|示例|演示|仅供|暂时|下次|以后|记住|禁止|取消|停止|暂停|(?:不要|别|先不|不用|不需要|无需|不想|不必).{0,6}(?:画|生图|出图|生成|做图|改图)|提示词|怎么|如何|为什么|多少|解释|翻译|润色|代码|故事|作文|文案|脚本|表格|清单|报告|视频|订单|查询/u
const multiple = /批量|多张|[两二三四五六七八九十几各2-9]\s*[张幅]|\d{2,}\s*[张幅]|一[组套]|再(?:画|做|来|生成)一[张幅]|\b(?:two|three|multiple|several)\s+(?:images|pictures|photos)\b/iu

export function safeImageText(text: string) {
  const normalized = text.normalize('NFKC')
  return !!text.trim() && text.length <= 1000 && ![unsafe, privateData, indirect, multiple].some(re => re.test(normalized))
}

/** 只能从本轮纯文本取出完整的原话片段。模型不能返回工具参数、素材号或另外编写提示词。 */
export function imageDecision(value: unknown, text: string): ImageDecision | undefined {
  if (!fields(value,['action','description']) || (value.action !== 'create' && value.action !== 'edit')
    || typeof value.description !== 'string' || value.description.trim() !== value.description
    || !text.includes(value.description) || !safeImageText(text) || !safeImageText(value.description)) return
  if (blocksImageSubmission(text)) return
  if (value.action === 'create' && (newest.test(text) || referencesOtherImage(text)
    || /这张图|那张图|原图|再来一张|修改|改图|换个背景|换成|改成|改为/u.test(text))) return
  return {action:value.action, description:value.description}
}

export const missingImage = '请先在当前会话生成图片，或用「【参考图 #素材编号】」指定要修改的图片。'
export const chooseImage = '这段对话有多张图片，请说明要改上一张，或用「【参考图 #素材编号】」指定图片。'

export function selectImage(text: string, candidates: Candidate[]) {
  if (!candidates.length) return missingImage
  // 只能自动选择最新成品。候选只有一条也不能覆盖用户明确排除或跨会话的指代。
  if (referencesOtherImage(text)) return candidates.length > 1 ? chooseImage :
    '当前会话没有可自动匹配的原图，请用「【参考图 #素材编号】」明确指定要修改的图片。'
  if (candidates.length > 1 && (!newest.test(text) || /第一张|倒数|最早|不是|不要|别用/u.test(text))) return chooseImage
  const target = candidates[0]
  return target.assetId && target.sha256 ? target : '最近的图片还没有可用成品，请等生成完成或指定参考图。'
}

export function routedInput(input: ImageInput) {
  return isImageInput(input) && safeImageText(input.instruction) && !blocksImageSubmission(input.instruction)
}
