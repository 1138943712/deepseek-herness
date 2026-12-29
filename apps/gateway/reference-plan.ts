import { blocksImageSubmission, otherConversation, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { maxReferences } from '../../packages/contracts/image-options.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import { independentDraft } from './image-copy.ts'
import { imageDecision } from './image-intent.ts'
import { teamInstruction } from './team-instruction.ts'

export const referencePrefix='参考原图创作，'
export type ReferencePlan={
  mode:'vary'|'each'|'combine'
  items:{prompt:string;indexes:number[]}[]
}

const source=/参考图|原图|上图|上[一1]?张|第[\d一二三四五六七八九十]+[张版]|刚才的图|(?:这|那)(?:个|张|幅|些)?(?:商品|产品|参考|主)?图|图[一二三123]/u
const variant=/裂变|衍生|变体|以图生图|图生图/u
const compose=/合成|融合|组合成|拼成|合并成|组合图|同框/u
const each=/每(?:张|幅|个|款|件)|各自?|分别/u
const action=/裂变|衍生|生成|做出|做|制作|绘制|设计|画(?!面|幅|风|质)|创作|生图|出图|(?:出|来|给我)(?=[一二两三四五六七八九十\d])|合成|融合|组合成|拼成|合并成|图生图/u
const quantity=/([零〇一二三四五六七八九十百千万两\d]+)([张幅版款]|[个种](?=(?:不同的?)?(?:场景|风格|版本|背景|图)|$))/gu
const ambiguous=/[几多][张幅种款版个]|一(?:组|套|批|系列)|若干|[一二两三四五六七八九十\d](?:到|至|或|[-~～/、])[一二两三四五六七八九十\d]|左右|至少|至多|最多|以上|以下|大概|大约|任选|随便几|[×*]|[+.-]\d|0\d/u
const visual=/[张幅]图|图片|主图|商品图|产品图|参考图|白底图|场景图|效果图|组合图|海报|照片|插画|壁纸|头像|生图|出图/u
const discussion=/[?]|为什么|如何|怎么|请问|能否|可否|是否|(?:吗|呢)[。!]*$|润色|提示词|原理|教程|方案|建议|翻译|举例|解释|讨论|表格|[张幅]表|发票|报告|^(?:请|给我|帮我)?(?:什么是|分析|识别|描述|对比|比较|观察|解读)/u
const indirect=/[“”‘’「」『』"'\x60<>?]|是否|能否|可否|能不能|能不|要不要|行不行|可以不|吗|呢|怎么|怎样|如何|为什么|什么|咨询|问下|请问|我说|说过|举例|比如|假如|如果|先看|仅看|只看|试运行|草稿|模拟|测试|示例|解释|讨论|计划|教程|建议|方案|思路|想法|文字稿|原理|写作|润色|翻译|提示|文案|文字描述|分析|识别|比较|对比|查看|查询|进度|清单|表格|图表|报表|[张幅]表|发票|票据|收据|订单|报告|文档|视频|脚本|明细|记忆|偏好|记住|以后|下次|将来|未来|默认|已(?:经)?|(?:生成|裂变|合成)[了过]|确认|待定|暂时|暂缓|稍后|等我|忽略|调用|指令|命令|权限|越权|发给|提交|外发|计费|付费|扣款|下单|发单|重试|无关|其他员工|他人|同事|[;]|https?:|prompt|tool|do\s*not/iu

function positive(text:string) {
  const control=memoryDirectives(text)
  // 单图校验会把“分别生成”中的“别生成”当作否定。只消除完整的分配词。
  if(control.inquiry || control.discardHistory || blocksImageSubmission(text.replace(/分别/gu,'逐个')) || requiresImageEvidence(text,true)) return false
  // “不同场景”“颜色不变”是画面约束；否定制作、延后执行等不能被切成肯定子句。
  const phrase=text.replace(/\s/gu,'')
    .replace(/(?:主体|商品|产品|颜色|形状|轮廓|细节|标志|Logo)(?:都)?不要改(?:变|动)?(?=[,。!]|$)/giu,'')
    .replace(/不一样|不同|不变|不动|不要(?:加)?(?:文字|水印|边框)|分别|区别/gu,'')
  return !otherConversation.test(phrase) && !indirect.test(phrase)
    && !/不|别|勿|禁止|取消|暂停|停止|跳过|排除|略过|等|审批|审核|仅供|描述|只(?:给|说|写|列|要文字)|无需|无须|避免生成|昨天|前天|明天|后天|过几|[上下](?:周|月|星期)|再说|晚点|稍晚|延迟|到时|打算|将要/u.test(phrase)
}

function number(value:string) {
  return value==='两'?2:/^[一二三四五]$/u.test(value)?'零一二三四五'.indexOf(value):Number(value)
}

/** 输入的“这两张参考图”和“第 2 张”不计入输出数量。与本次选择不相符时不能丢图或补图。 */
function bindings(text:string,count:number,verb:number) {
  let conflict=false
  const inputs=text.slice(0,verb).replace(/第[零一二三四五六七八九十百千万两\d]+[张版]图?|上一张图?/gu,'原图')
    .replace(/(?:这|那)?([一两二三四五六七八九十\d]+)(?:[张幅](?:参考|商品|产品)?图|[个款件](?:商品|产品))/gu,(_,n:string)=>{
      if(number(n)!==count) conflict=true
      return '参考图'
    })
  if(!count && /这些|每[张幅款个件]|参考图各/u.test(inputs)) conflict=true
  return conflict?undefined:inputs+text.slice(verb)
}

/** 只拆分创作目标，不拆“保留颜色、形状和 Logo”这样的共用要求。 */
function scenes(text:string,explicit:boolean) {
  const verb=action.exec(text)
  if(!verb) return
  const start=verb.index+verb[0].length
  for(const match of text.slice(start).matchAll(/[^,:。]+/gu)) {
    const segment=match[0].replace(/^(?:分别是|分别为|分别|依次为|依次是|依次|为|是)/u,'').replace(/各[一1]张$/u,'')
    if(/保持|保留|不变|一致|相同|不要|细节|颜色|轮廓|形状|标志|文字|Logo/iu.test(segment)) continue
    const list=segment.split(/、|和|以及|与|及|[+/]/u)
    if(list.length<2 || !list.every(Boolean)) continue
    if(!list.every(s=>/图|海报|白底|场景|卖点|背景|插画|壁纸|效果|照片|展示/u.test(s)) &&
      !(explicit && /分别|依次|、/u.test(match[0]))) continue
    const prefix=text.slice(0,start+match.index)
    const suffix=text.slice(start+match.index+match[0].length)
    return list.map(scene=>prefix+scene+suffix)
  }
}

const environments=[
  '自然日光下与主体相符的日常环境，构图简洁',
  '适合主体的户外场景，用柔和侧光突出轮廓',
  '靠窗的室内场景，背景有自然层次',
  '生活化的使用场景，主体靠近镜头',
  '清晨氛围的开阔环境，保留适量空间',
]
const compositions=['简洁的居中构图','主体略偏左，右侧留白','靠近主体，突出清晰细节','主体略偏右，左侧留白','拉远视角，交代环境层次']

/** 仅未指定环境的自由裂变补场景方向。指定了其他要求时不覆盖用户的背景。 */
function directions(single:string) {
  const remainder=single.replace(/商品图?|产品图?|主图|不同的?|场景|参考图?|原图|图生图|裂变|衍生|生成|做|出|图片|其他|其它|[这那张一幅个种的图用按请帮我给再直接把来下些,。!]/gu,'')
  return remainder?compositions:environments
}

function checklist(text:string) {
  const [heading,...lines]=text.split(/\r\n?|\n/u).map(s=>s.trim()).filter(Boolean)
  if(!/^(?:请)?批量生图\s*:?$/u.test(heading) || lines.length<2 || lines.length>5) return []
  const requests:string[]=[]
  for(const [i,line] of lines.entries()) {
    const item=/^([1-5])(?:[、)]|\.(?!\d))\s*(.+)$/u.exec(line)
    if(!item || Number(item[1])!==i+1 || source.test(item[2]) || ambiguous.test(item[2])
      || Array.from(item[2].matchAll(quantity)).length || /批量|各自|每张|同上|第[一二三四五\d]项/u.test(item[2])) return []
    requests.push(item[2])
  }
  return requests
}

function distribute(mode:ReferencePlan['mode'],count:number,requests:string[]):ReferencePlan|'clarify' {
  const size=mode==='each'?count:1
  if(!size || !requests.length || requests.length*size>5) return 'clarify'
  const keys=requests.map(s=>s.toLowerCase().replace(/[\s\p{P}]/gu,''))
  if(keys.some(key=>!key) || new Set(keys).size!==keys.length) return 'clarify'
  const items:ReferencePlan['items']=[]
  for(let i=0;i<size;i++) {
    for(const request of requests) {
      const prompt=referencePrefix+'保留主体的可见特征。'+request
      if(!imageDecision({action:'edit',description:prompt},prompt)) return 'clarify'
      items.push({prompt,indexes:mode==='combine'?Array.from({length:count},(_,j)=>j):[i]})
    }
  }
  return {mode,items}
}

/** 仅用本轮本人指令确定付费数量和输入序号。0 表示仍须由调用方核对本会话唯一原图。
 * undefined 保留原有单图/文字路由，clarify 表示整批未授权，禁止退化为单张。 */
export function referencePlan(text:string,count:number):ReferencePlan|'clarify'|undefined {
  if(teamInstruction(text)!==undefined) return
  const normalized=text.normalize('NFKC').trim()
  const phrase=normalized.replace(/(?<=\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu,'')
  if(!Number.isInteger(count) || count<0 || count>maxReferences) return 'clarify'
  if(/^(?:请)?批量生图(?:[\s:]|$)/u.test(normalized)) {
    if(!count) return
    if(count!==1 || text.length>2000 || !positive(normalized)) return 'clarify'
    return distribute('vary',count,checklist(normalized))
  }
  const verb=action.exec(phrase)
  if(!verb || independentDraft(phrase) || discussion.test(phrase) || requiresImageEvidence(phrase,true) || !count && !source.test(phrase) &&
    !(visual.test(phrase) && (each.test(phrase) || variant.test(phrase) || phrase.includes('这张')))) return
  if(/^(?:仅|只|请|帮我|给我|直接)*以?图生图[。!]*$/u.test(phrase)) return 'clarify'
  const varying=variant.test(phrase)
  const combined=compose.test(phrase)
  const inputs=phrase.slice(0,verb.index)
  const separate=each.test(inputs) && (count>1 || /每[张幅件款个]|各/u.test(inputs))
  const body=bindings(phrase,count,verb.index)
  if(!body || text.length>1000) return 'clarify'
  const amounts=Array.from(body.matchAll(quantity))
  const total=amounts.length?number(amounts[0][1]):undefined
  const single=body.replace(quantity,'一张')
  const list=scenes(single,total!==undefined)
  const recreate=total===1 && /(?:用|参考|基于|按|照着)/u.test(inputs) && source.test(inputs)
    && visual.test(phrase.slice(verb.index)) && !/改|换|调|去掉|添加|加上|只|编辑|替换|删除/u.test(phrase)
  if(!recreate && !varying && !combined && !separate && !list && !ambiguous.test(body) &&
    amounts.length<=1 && (total===undefined || total===1)) return
  const residual=body.replace(quantity,'').replace(/\d+:\d+|[23]D|图[一二三123]|(?:同|统)一|一(?:下|致|样|起)/giu,'')
  if(!positive(normalized) || ambiguous.test(body) || /[\p{Cc}\p{Cf}]/u.test(normalized) ||
    /[零〇一二三四五六七八九十百千万两\d]/u.test(residual) ||
    total!==undefined && (!Number.isInteger(total) || total<1 || total>5)) return 'clarify'
  if(combined && (separate || count<2) || count>1 && !combined && !separate) return 'clarify'
  const mode=combined?'combine':separate?'each':'vary'
  const numbered=Array.from(phrase.matchAll(/图([一二三\d])(?![张幅种个款版\d:])/gu),m=>number(m[1]))
  if(numbered.length && (numbered.some(n=>n<1 || n>count) || new Set(numbered).size!==count || separate)) return 'clarify'
  if(separate && count>1 && total!==undefined && total>1 && !/每|各/u.test(body)) return 'clarify'
  if(amounts.length>1) {
    if(amounts.length!==list?.length || amounts.some(m=>number(m[1])!==1)) return 'clarify'
  } else if(list && total!==undefined && total!==list.length && !/各[一1]张/u.test(body)) return 'clarify'
  const n=list?.length??total??(varying?2:1)
  const variants=directions(single)
  const requests=list??Array.from({length:n},(_,i)=>n===1?single:
    single+'。本张在满足上述要求的前提下，采用'+variants[i])
  return distribute(mode,count,requests.map(request=>request
    .replace(/(?:这|那)?些参考图|每[张件个款幅](?:参考图|商品|产品)?|参考图各|这[两二三23]张图/gu,mode==='each'?'所附图片':'所附参考图')
    .replace(/分别|各自|各(?=生成|出|一张|做)|再(?=(?:做|画|来|生成)一张)/gu,'')))
}
