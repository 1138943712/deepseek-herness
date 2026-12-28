import { aspectCodes, isAspectRatio, maxReferences, type AspectRatio } from '../../packages/contracts/image-options.ts'
import { explicitReference } from '../../packages/contracts/image-intent.ts'

export type Selection={selected?:string;additional?:string[];aspectRatio?:AspectRatio}
type Parsed=Selection & {instruction:string;error?:string}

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
  const ratios=new Set(ratio?[ratio[1].replace('：',':')]:[])
  if(ids.length || ratio || /生图|出图|画|海报|图片|改图|宽高比|比例|横版|竖版|壁纸|改成|换成|生成.{0,4}[张幅]/u.test(instruction)) {
    for(const item of instruction.matchAll(/(?<!\d)(\d+)\s*[:：]\s*(\d+)(?!\d)/gu)) ratios.add(item[1]+':'+item[2])
  }
  const [aspectRatio]=ratios
  if(ratios.size>1 || aspectRatio && !isAspectRatio(aspectRatio))
    return {instruction:'',error:'请选择一个支持的画幅，例如 4:3 或 16:9。'}
  if(ids.length>1) {
    const index=(token:string)=>'一二三'.indexOf(token)+1 || Number(token)
    for(const [,token] of instruction.matchAll(/(?:第([一二三四五六七八九十\d]+)张)/gu))
      if(!(index(token)>0 && index(token)<=ids.length)) return {instruction:'',error:'指定的图片不在本次参考图中。'}
    instruction=instruction.replace(/第([一二三123])张图?/gu,(_,n:string)=>'图'+'一二三'[index(n)-1])
      .replace(ids.length===2?/这[两二2]张图/gu:/这[三3]张图/gu,'这些参考图')
  }
  return {instruction,selected:ids[0],additional:ids.slice(1),aspectRatio:isAspectRatio(aspectRatio)?aspectRatio:undefined}
}

/** 首选原任务的请求比例，上传图按实际尺寸匹配已支持比例。 */
export function originalRatio(width:number,height:number):AspectRatio {
  for(const key of Object.keys(aspectCodes)) {
    const [w,h]=key.split(':').map(Number)
    if(isAspectRatio(key) && Math.abs(width*h/(height*w)-1)<=0.02) return key
  }
  return '1:1'
}
