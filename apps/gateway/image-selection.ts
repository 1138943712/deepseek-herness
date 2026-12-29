import { aspectCodes, isAspectRatio, maxReferences, type AspectRatio } from '../../packages/contracts/image-options.ts'
import { explicitReference } from '../../packages/contracts/image-intent.ts'

export type Selection={selected?:string;additional?:string[];aspectRatio?:AspectRatio}
type Parsed=Selection & {instruction:string;error?:string}

// 成品文字中也可能有「图二」、比例或时间。按引号分段，保留奇数位的字面原文。
const quoted=/(“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'|「[^」]*」|『[^』]*』)/gu
const visual=/生图|出图|画|海报|图片|改图|主图|横版|竖版|壁纸|生成.{0,4}[张幅]/u
const formatWord=/(?:画幅|宽高比|长宽比|比例)(?:设为|设置为|调为|改为|改成|换成|调整为|使用|采用|为|是|用|:)?$/u
const caption=/(?:标题|文字|文案|字样|写上?|标注|时刻|时间|比分|开抢|活动|营业|早上|上午|中午|下午|晚[上间]|今晚|凌晨)[^,。;!?\n]{0,24}$/u

function requestedRatios(body:string,selected:boolean) {
  const text=body.normalize('NFKC')
  const ratios=new Set<string>()
  for(const match of text.matchAll(/(\d+)\s*:\s*(\d+)/gu)) {
    const before=text.slice(0,match.index).replace(/[ \t]/gu,'')
    const after=text.slice(match.index+match[0].length).trimStart()
    const ratio=match[1]+':'+match[2]
    // 明确画幅优先校验。其余场合不能把海报的营业时段和比分当成画幅。
    const declared=formatWord.test(before) || /^(?:的)?(?:比例|宽高比|长宽比|画幅)/u.test(after)
    if(!declared) {
      if(!selected && !visual.test(text)) continue
      if(caption.test(before) || /^(?:开抢|开始|截止|结束|开售|分|点|时|的?比分)/u.test(after)) continue
      const layout=/^的?\s*(?:海报|横版|竖版|图片|壁纸|画布)/u.test(after)
      if(!layout && /^(?:[01]?\d|2[0-3]):[0-5]\d$/u.test(ratio) && !isAspectRatio(ratio)) continue
    }
    ratios.add(ratio)
  }
  return ratios
}

const labels='一二三'
// 不吞掉「生图一次」「主图 4:3」里的数量或画幅。超出支持范围的完整数字也必须参与校验。
const figure=/第\s*([零〇一二三四五六七八九十百千万两\d０-９]+)\s*[张幅](?:图片?|照片)?|图(?:片)?\s*([零〇一二三四五六七八九十百千万两\d０-９]+)(?![零〇一二三四五六七八九十百千万两\d０-９次张幅个组]|\s*[:：]\s*[\d０-９])/gu
const conflict='请只指定一张要修改的主图，其他图片可以用作参考。'
const unavailable='指定的图片不在本次参考图中，请补充或重新选择。'
const missing='请先选择要使用的参考图，再按选图顺序说明要求。'

/** 以明确的主图或被修改对象作为父版。图号按原选图顺序解释，交给模型时才统一改为新顺序。 */
function bindReferences(parts:string[],ids:string[],plain:string):Parsed {
  const matches=Array.from(plain.matchAll(figure))
  const replace=(map:(token:string)=>string)=>parts.map((part,n)=>n%2?part:
    part.replace(figure,(_,ordinal:string|undefined,number:string)=>map(ordinal??number))).join('')
  if(!ids.length) {
    // 没有本轮附件时保留已有会话序号规则，裸图号不能被当作最近一张。
    if(!matches.some(m=>m[2]) || !/改|换|编辑|重绘|参考|调整|识别|描述|分析/u.test(plain))
      return {instruction:parts.join('')}
    if(matches.length!==1) return {instruction:'',error:missing}
    return {instruction:replace(token=>'第'+token.normalize('NFKC')+'张图')}
  }
  if(/第\s*[零〇一二三四五六七八九十百千万两\d]+版|上(?:一)?张|上图|之前那张|前一张|最早那张|倒数第|刚才那张|最新一张/u.test(plain.normalize('NFKC')))
    return {instruction:'',error:conflict}
  const index=(token:string)=>token.length===1 && labels.includes(token) ? labels.indexOf(token)+1 : Number(token.normalize('NFKC'))
  const readOnly=/^(?:请|帮我|请帮我)?(?:分析|解释|比较|对比|看看|检查)|[?？]/u.test(plain)
  const targets=new Set<number>()
  for(const m of matches) {
    const position=index(m[1]??m[2])
    if(!Number.isInteger(position) || position<1 || position>ids.length) return {instruction:'',error:unavailable}
    if(readOnly) continue
    const before=plain.slice(0,m.index).replace(/\s/gu,'')
    const after=plain.slice(m.index+m[0].length).replace(/\s/gu,'')
    const role=/^(?:都|同时|分别都?)?(?:作为|作|做|设为|用作|为|当作|当|是)(?:主图|底图|基准图?|主参考图?|主(?!色|角))/u.test(after)
      || /(?:主图|底图|基准图|主参考图?)(?:用|选|选择|为|是|设为|[:：])$/u.test(before)
    const edit=/(?:改|编辑|重绘|调整|替换|修改|美化)$/u.test(before)
      || /^(?:的)?(?:背景|底色|文字|标题|颜色|配色|构图|风格)?(?:改成|改为|换成|换为|替换成|换掉|调亮|调暗)/u.test(after)
    if(/(?:别|不要|不用|不以|不选|不改|排除|不是|不把)(?:使用|参考|编辑|修改|改|用|以)?$/u.test(before)
      || role && /(?:和|、|与|及|或|\/)$/u.test(before)) return {instruction:'',error:conflict}
    if(!role && !edit) continue
    targets.add(position)
  }
  if(targets.size>1) return {instruction:'',error:conflict}
  const [primary=1]=targets
  const order=[primary,...ids.map((_,i)=>i+1).filter(i=>i!==primary)]
  const [selected,...additional]=order.map(position=>ids[position-1])
  const instruction=replace(token=>'图'+labels[order.indexOf(index(token))])
  return {selected,additional,instruction}
}

/** 消息只携带不可信的选择意向，不能代替数据库归属核验。 */
export function selection(text:string):Parsed {
  let instruction=text.trim()
  const ids:string[]=[]
  let ref=explicitReference(instruction)
  while(ref) {
    if(ids.includes(ref.assetId) || ids.length>=maxReferences) return {instruction:'',error:'请选一至三张不同的参考图。'}
    ids.push(ref.assetId)
    instruction=ref.instruction.trim()
    ref=explicitReference(instruction)
  }
  const ratio=/^【比例 ([0-9]{1,3}[:：][0-9]{1,3})】\s*/u.exec(instruction)
  if(ratio) instruction=instruction.slice(ratio[0].length)
  if(/【\s*(?:参考图|比例)/u.test(instruction)) return {instruction:'',error:'图片选择格式无效，请重新选择参考图和比例。'}
  if((ratio || ids.length) && !instruction) return {instruction:'',error:'请说明需要怎样处理图片。'}
  const parts=instruction.split(quoted)
  const plain=parts.map((part,n)=>n%2?'…':part).join('')
  const ratios=requestedRatios(plain,ids.length>0 || !!ratio)
  if(ratio) ratios.add(ratio[1].replace('：',':'))
  const [aspectRatio]=ratios
  if(ratios.size>1 || aspectRatio && !isAspectRatio(aspectRatio))
    return {instruction:'',error:'请选择一个支持的画幅，例如 4:3 或 16:9。'}
  // 批量标题后的换行和首个编号不能被拼成“图 1”参考图。
  if(/^(?:请)?批量生图(?:[\s:：]|$)/u.test(instruction)) {
    return {instruction,...(ids.length?{selected:ids[0],additional:ids.slice(1)}:{}),aspectRatio:isAspectRatio(aspectRatio)?aspectRatio:undefined}
  }
  if(ids.length>1) parts.forEach((part,n)=>{
    if(n%2===0) parts[n]=part.replace(ids.length===2?/这[两二2]张图/gu:/这[三3]张图/gu,'这些参考图')
  })
  const target=bindReferences(parts,ids,plain)
  return {...target,aspectRatio:isAspectRatio(aspectRatio)?aspectRatio:undefined}
}

/** 首选原任务的请求比例，上传图按实际尺寸匹配已支持比例。 */
export function originalRatio(width:number,height:number):AspectRatio {
  for(const key of Object.keys(aspectCodes)) {
    const [w,h]=key.split(':').map(Number)
    if(isAspectRatio(key) && Math.abs(width*h/(height*w)-1)<=0.02) return key
  }
  return '1:1'
}
