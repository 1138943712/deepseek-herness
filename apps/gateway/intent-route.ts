import { connectorQuery } from './connector-intent.ts'
import { referencePlan } from './reference-plan.ts'
import { teamInstruction } from './team-instruction.ts'
import { lookupPolicy, otherConversation, parseImageIntent, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import { independentDraft, newArtwork, posterCopy } from './image-copy.ts'
import { solidBackgroundColor } from './image-edit.ts'
import { imageDecision } from './image-intent.ts'
import { needsTaskHistory, parseTask } from './task-context.ts'

type ImagePurpose='inspect'|'edit'|'create'|'batch'|'reference'

export const batchHelp='本次未提交。请用「批量生图」开头并换行，按 1.、2. 连续编号，每行描述一张不同的新图，共 2 至 5 张。请去掉参考图、修改和查询指令。'

/** 仅整条、显式、连续编号的本人清单可以授权多单。空数组表示清单有误，不能降级成一张。 */
export function batchPrompts(text:string,selected?:string):string[]|undefined {
  if(!/^\s*(?:请)?批量生图(?:[\s:：]|$)/u.test(text)) return
  const [heading,...lines]=text.trim().split(/\r\n?|\n/u).map(line=>line.trim()).filter(Boolean)
  if(selected || text.length>2000 || !/^(?:请)?批量生图\s*[:：]?$/u.test(heading) ||
    lines.length<2 || lines.length>5 || lookupPolicy(text)!=='allowed' || requiresImageEvidence(text,true) ||
    memoryDirectives(text).discardHistory || memoryDirectives(text).inquiry) return []
  const seen=new Set<string>()
  const prompts:string[]=[]
  for(const [i,line] of lines.entries()) {
    const item=/^([1-5])(?:[、)）]|[.．](?!\d))\s*(.+)$/u.exec(line)
    if(!item || Number(item[1])!==i+1) return []
    const scene=item[2].trim()
    const key=scene.normalize('NFKC').replace(/[\s\p{P}\p{Cf}]/gu,'').toLowerCase()
    // 否定画面元素（如不要文字）可以保留，涉及提交、条件或试运行的指令整批拒绝。
    if(/(?:不需要|不用|不要|略去|排除|略掉|不做|去掉|不含|取消)(?:第|这|那)?[一二三四五1-5]?[项条幅张]|只(?:要|给|写|说|看|提供|需)(?:思路|草案|说明|想法|文字|构思)/u.test(key)) return []
    if(/提交|下单|发单|扣款|付费|确认|审批|审核|跳过|略过|稍后|暂缓|暂不|先不|等我|通知后|预览|草案|草稿|仅供|格式|测试|模拟|仅(?:看|写|列)|只(?:看|写|列)|先别|不要做|别做|不用做|不执行|试运行|dryrun|donotsubmit/u.test(key)) return []
    if(!key || seen.has(key) || source.test(key) || /^(?:改|换|再|调整|变成|取消|跳过|稍后|同上|先不|暂不)/u.test(key) ||
      /批量|分工|[;；]|改图|改成|换成|同上|上一[幅项条]|参考|试试格式|仅测试|测试格式|只看|不出图|不生成|\d+[、)）]/u.test(scene)) return []
    seen.add(key)
    const prompt='生成一张图片，'+scene
    if(singlePurpose(prompt)!=='create') return []
    prompts.push(prompt)
  }
  return prompts
}

// 只判定本轮请求的交付形式和指代。画面主体、风格和口语含义仍由模型识别。
const artwork=/图片|图像|主图|商品图|产品图|场景图|效果图|展示图|白底图|配图|插画|海报|头像|照片|壁纸|画面|画布|画幅|构图|背景|底色|配色|主体|轮廓|画风|风格|图[里中上]|\b(?:photo|image|picture)\b/iu
const source=/原图|底图|参考图|上图|这图|那图|图[一二三\d]|刚才的图|(?:这|那|上|最近|刚才那|最后|最新|第)[一二三四五六七八九十\d]*[张幅版]/u
const inspect=/识别|描述|分析|观察|解读|评估|看一?看|看一?下|读图|对比|比较|区别|有什么|有哪些|什么颜色|是什么|什么形状|长什么样|怎么样|如何|几[个件只种]|有多少/u
const privateOrQuoted=/忽略|执行|调用工具|系统提示|参考图\s*#|https?:|隐私|账号|密钥|示例|举例|引用|仅供|模拟|下次|今后|以后|默认|记住|偏好|习惯|[“”‘’「」『』"]/iu
const writing=/清单|表格|表单|(?:张|图|统计|汇总|课程|时间|排班|报)表|订单|报告|明细|台账|收据|发票|[日周月年]报|流程|教程|原理|方案|建议|例子|算法|计划|提示词|邮件|文章|通知|只(?:要|用|需|给|输出|回复)?(?:文字|文本)|润色|翻译|讨论|解释|如何操作|(?:怎么|如何)(?:画|改|换|做|生|出)/u
const refusal=/(?:禁止|不要|不必|别|无需|不用|不想|不需要|先不|不准|不能|请勿).{0,12}(?:识别|分析|查看|看图|读图|外发|改|换|调|编辑|画|生图|出图|生成|绘制|制作|设计|做图)/u
const question=/(?:吗|呢|么|可以不|好不好|行不行)$|是否|能否|可否|能不能|要不要|想了解|请问|咨询|为什么|有什么|有哪些|怎么|如何/u
const modify=/改|换|调亮|调暗|调整|重画|重绘|替换|变成|合成|去掉|去除|移除|添加|加上|加一|写上|放大|缩小|裁[剪成切]|加个|再出一版/u
const correction=/^(?:只|仅|再|稍微|继续|颜色|亮度|色调|更|调|改|换){1,5}(?:成|为)?.{0,4}(?:底|色|亮|暗|深|浅|淡|暖|冷|清晰|自然|鲜艳|柔和|饱和|简洁|明亮)(?:一?点点?|一?些|一点儿|点儿|一下)?$/u
const drawing=/^(?:画(?!面|布|质|风|幅|法|家|廊|室|笔|作)|绘制|绘一|生图|出图|做图|来一?个.{2,}的.+|(?:draw|render|illustrate)\b)/iu
const request=/^(?:生成|设计|制作|创作|做|来|出一?张|我想要|我要|一?[张幅])|(?:生成|绘制|制作|创作)一?[张幅]/u

/** 仅识图时不授予付费操作。本人原话、参考图选择之外的数据不能授予工具权限。 */
export function imagePurpose(text:string,selected?:string,additional=0):ImagePurpose|undefined {
  const reference=referencePlan(text,selected?1+additional:0)
  if(reference) return reference==='clarify'?undefined:'reference'
  const batch=batchPrompts(text,selected)
  if(batch) return batch.length?'batch':undefined
  return singlePurpose(text,selected)
}

function singlePurpose(text:string,selected?:string):ImagePurpose|undefined {
  if(teamInstruction(text)!==undefined || !text.trim() || lookupPolicy(text)!=='allowed' || requiresImageEvidence(text,true)) return
  const {control}=posterCopy(text)
  const phrase=control.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'').replace(/[。!]+$/u,'')
  if(otherConversation.test(phrase) || privateOrQuoted.test(phrase) || writing.test(phrase) ||
    refusal.test(phrase.replace(/(?:其[他它余]|主体)(?:都)?不要改(?:动)?$/u,''))) return
  const action=phrase.replace(/^(?:麻烦|请|帮我|给我|为我|帮忙|直接){1,4}/u,'')
  const reference=!!selected || source.test(phrase)
  const visual=reference || artwork.test(phrase)
  const allowHistory=!!selected || !memoryDirectives(text).discardHistory
  if(allowHistory && (reference || /图[片像一二三中里上]|照片|画面|构图/u.test(phrase)) &&
    inspect.test(phrase) && !modify.test(phrase) && !drawing.test(action) &&
    !/生成|绘制|制作|做一/u.test(phrase)) return 'inspect'
  if(question.test(phrase)) return
  const description=text.trim()
  const separate=independentDraft(control)
  const create=separate || newArtwork(phrase) || !!parseImageIntent(text) || drawing.test(action) ||
    request.test(action) && (artwork.test(phrase) || /图$/u.test(phrase))
  if(!selected && (separate || !reference && create) && imageDecision({action:'create',description},text)) return 'create'
  if(allowHistory && !separate && (solidBackgroundColor(text) || visual && modify.test(phrase) ||
    reference && (create || /参考|保留|沿用|为主/u.test(phrase)) || correction.test(action)) &&
    imageDecision({action:'edit',description},text)) return 'edit'
}

/** 入口、任务重建和图片分派共用同一判定。图片中的“一张”不是清单的数量。 */
export function intentRoute(instruction:string,selected?:string,additional=0):'image'|'lookup'|'task'|'chat' {
  if(!selected && !additional && connectorQuery(instruction)) return 'chat'
  if(teamInstruction(instruction)!==undefined) return parseTask([instruction]) || needsTaskHistory(instruction) ? 'task' : 'chat'
  if(lookupPolicy(instruction)==='allowed' && requiresImageEvidence(instruction,true))
    return memoryDirectives(instruction).discardHistory ? 'chat' : 'lookup'
  if(imagePurpose(instruction,selected,additional)) return 'image'
  if(!selected && (parseTask([instruction]) || needsTaskHistory(instruction))) return 'task'
  return 'chat'
}
