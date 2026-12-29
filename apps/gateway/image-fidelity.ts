import sharp from 'sharp'
import { archiveBytes, validDimensions } from '../../packages/contracts/assets.ts'

type RGB = readonly [number,number,number]
interface Frame { data:Buffer; width:number; height:number }
interface Shape { color:RGB; x:number; y:number; width:number; height:number; fill:number }

// 单次最多 4 Mi 像素。逐图分析，RGBA、连通队列和标记各占 4、4、1 字节/像素。
const pixelBudget=2048*2048
const png=Buffer.from('89504e470d0a1a0a','hex')

async function decode(input:Buffer):Promise<Frame|undefined> {
  if(!Buffer.isBuffer(input) || input.length<45 || input.length>archiveBytes || !input.subarray(0,8).equals(png)) return
  const width=input.readUInt32BE(16), height=input.readUInt32BE(20)
  if(!validDimensions(width,height) || width*height>pixelBudget) return
  const image=sharp(input,{failOn:'warning',limitInputPixels:pixelBudget}).timeout({seconds:5})
  const meta=await image.metadata()
  if(meta.format!=='png' || meta.depth!=='uchar' || (meta.pages??1)!==1 || (meta.orientation??1)!==1 || meta.hasProfile) return
  const {data,info}=await image.ensureAlpha().raw().toBuffer({resolveWithObject:true})
  if(info.channels===4 && info.width===width && info.height===height) return {data,width,height}
}

function distance(data:Buffer,idx:number,color:RGB) {
  return Math.max(Math.abs(data[idx]-color[0]),Math.abs(data[idx+1]-color[1]),Math.abs(data[idx+2]-color[2]))
}

function spread(one:RGB,two:RGB) {
  return Math.max(Math.abs(one[0]-two[0]),Math.abs(one[1]-two[1]),Math.abs(one[2]-two[2]))
}

// 透明通道给出明确的覆盖率，直接合成。半透明蒙层、无主体的空图不猜测背景。
function flatten(frame:Frame,target:RGB) {
  const {data}=frame
  let opaque=0,empty=0,partial=false
  for(let i=0;i<data.length;i+=4) {
    const a=data[i+3]
    if(a===255) { opaque++; continue }
    if(a===0) empty++
    else partial=true
    for(let c=0;c<3;c++) data[i+c]=Math.round((data[i+c]*a+target[c]*(255-a))/255)
  }
  if(!opaque || (partial && !empty)) return 'unsupported'
  if(!empty) return 'opaque'
  // 仅主体内部有透明洞时，直接合成会修改主体却没换掉背景。
  const {width:w,height:h}=frame
  const clearCorners=[0,w-1,w*(h-1),w*h-1].filter(p=>data[p*4+3]===0)
  if(clearCorners.length<3 || empty<w*h*.01) return 'unsupported'
  for(let i=3;i<data.length;i+=4) data[i]=255
  return 'transparent'
}

function border({data,width,height}:Frame):RGB|undefined {
  const first:RGB=[data[0],data[1],data[2]]
  let r=0,g=0,b=0,n=0
  for(let y=0;y<height;y++) for(let x=0;x<width;x+=(y===0 || y===height-1 ? 1 : width-1)) {
    const i=(y*width+x)*4
    if(distance(data,i,first)>10) return
    r+=data[i];g+=data[i+1];b+=data[i+2];n++
  }
  return [Math.round(r/n),Math.round(g/n),Math.round(b/n)]
}

function median(histogram:Uint32Array,total:number) {
  let i=0
  while(i<255 && (total-=histogram[i]*2)>0) i++
  return i
}

// 只在连通区域外沿恢复原底色的混合分量，主体内部（含白色高光和图案）保持原样。
function blendEdge(data:Buffer,i:number,bg:RGB,fg:RGB,target:RGB) {
  let dot=0,norm=0
  for(let k=0;k<3;k++) {
    const delta=fg[k]-bg[k]
    dot+=(data[i+k]-bg[k])*delta
    norm+=delta*delta
  }
  const alpha=dot/norm
  if(alpha<=0 || alpha>=1) return
  for(let k=0;k<3;k++) if(Math.abs(data[i+k]-bg[k]-alpha*(fg[k]-bg[k]))>14) return
  for(let k=0;k<3;k++) data[i+k]=Math.round(alpha*fg[k]+(1-alpha)*target[k])
}

function shapes(frame:Frame,target?:RGB):Shape[]|undefined {
  const {width:w,height:h,data}=frame
  if(w<12 || h<12) return
  const borderColor=border(frame)
  if(!borderColor) return
  const bg=borderColor
  const n=w*h
  const queue=new Uint32Array(n)
  const mark=new Uint8Array(n)
  // 0 未访问，1 与边缘连通的底色，2 已处理的主体或封闭区域。
  function flood(start:number,label:1|2) {
    let end=0
    function take(p:number) {
      if(!mark[p] && (label===2 || distance(data,p*4,bg)<=10)) {
        mark[p]=label
        queue[end++]=p
      }
    }
    take(start)
    for(let j=0;j<end;j++) {
      const p=queue[j]
      if(p%w) take(p-1)
      if(p%w!==w-1) take(p+1)
      if(p>=w) take(p-w)
      if(p<n-w) take(p+w)
    }
    return end
  }
  const exterior=flood(0,1)
  if(exterior<n*.08 || exterior>n*.999) return
  let error=0
  for(let j=0;j<exterior;j++) {
    const i=queue[j]*4
    error+=distance(data,i,bg)
    if(target) data.set(target,i)
  }
  if(error>exterior*2.5) return

  const result:Shape[]=[]
  let stray=0
  for(let start=0;start<n;start++) {
    if(mark[start]) continue
    const count=flood(start,2)
    if(count<Math.max(12,n*.0005)) {
      // 噪点不改写。成片杂色或过多碎片则没有可靠蒙版。
      if((stray+=count)>n*.0003) return
      continue
    }
    if(result.length>=12) return
    const r=new Uint32Array(256),g=new Uint32Array(256),b=new Uint32Array(256)
    for(let j=0;j<count;j++) {
      const i=queue[j]*4
      r[data[i]]++;g[data[i+1]]++;b[data[i+2]]++
    }
    const color:RGB=[median(r,count),median(g,count),median(b,count)]
    const contrast=spread(bg,color)
    if(contrast<56 || target && spread(target,color)<20) return
    let core=0,left=w,top=h,right=0,bottom=0
    for(let j=0;j<count;j++) {
      const p=queue[j],i=p*4
      const x=p%w,y=Math.floor(p/w)
      if(!x || !y || x===w-1 || y===h-1) return
      const delta=distance(data,i,color)
      if(delta<=12) core++
      if(delta<contrast/2) {
        left=Math.min(left,x);right=Math.max(right,x)
        top=Math.min(top,y);bottom=Math.max(bottom,y)
      }
      if(target && delta>12 && (mark[p-1]===1 || mark[p+1]===1 || mark[p-w]===1 || mark[p+w]===1 ||
        (x>=2 && mark[p-2]===1) || (x+2<w && mark[p+2]===1) || mark[p-2*w]===1 || mark[p+2*w]===1))
        blendEdge(data,i,bg,color,target)
    }
    const width=right-left+1,height=bottom-top+1
    if(core<count*.9 || width<4 || height<4) return
    result.push({color,x:left+width/2,y:top+height/2,width,height,fill:core/(width*height)})
  }
  return result.length ? result : undefined
}

/** 仅处理调用方已验证归属和摘要的单帧 PNG。结果需另存为新版本，无法可靠分离时不返回图。 */
export async function replaceSolidBackground(input:Buffer,rgb:RGB):Promise<Buffer|undefined> {
  if(!Array.isArray(rgb) || rgb.length!==3 || [...rgb].some(n=>!Number.isInteger(n) || n<0 || n>255)) return
  try {
    const frame=await decode(input)
    if(!frame) return
    const mode=flatten(frame,rgb)
    if(mode==='unsupported' || mode==='opaque' && !shapes(frame,rgb)) return
    const {data,width,height}=frame
    const result=await sharp(data,{raw:{width,height,channels:4}}).timeout({seconds:5}).removeAlpha().png().toBuffer()
    if(result.length<=archiveBytes) return result
  } catch {
    // 损坏文件和解码超时都不产生可交付的局部编辑结果。
    return undefined
  }
}

async function inspect(input:Buffer) {
  const frame=await decode(input)
  if(!frame || flatten(frame,[255,255,255])==='unsupported') return
  return shapes(frame)
}

function compare(original:Shape[],actual:Shape[]) {
  if(original.length!==actual.length) return ['主体数量发生变化，请核对。']
  const remaining=[...actual]
  const issues=new Set<string>()
  for(const a of original) {
    const dist=(b:Shape)=>Math.hypot(a.x-b.x,a.y-b.y)
    remaining.sort((x,y)=>dist(x)-dist(y))
    const b=remaining.shift()
    if(!b) break
    if(spread(a.color,b.color)>7) issues.add('颜色')
    if(dist(b)>Math.max(3,.01*Math.min(a.width,a.height))) issues.add('位置')
    if(Math.abs(a.width-b.width)>Math.max(2,a.width*.02) || Math.abs(a.height-b.height)>Math.max(2,a.height*.02))
      issues.add('尺寸')
    if(Math.abs(a.fill-b.fill)>.06) issues.add('轮廓')
  }
  return issues.size ? ['主体'+[...issues].join('、')+'与原图有差异，请核对。'] : []
}

// 新场景允许主体缩放与移动。只在两图各自有一个清晰的纯色主体时提示显著差异。
// 可能涉及主动改色、造型或角度变化的指令交给视觉模型结合要求判断。
function compareVariation(text:string,original:Shape[],actual:Shape[]) {
  if(original.length!==1 || actual.length!==1) return []
  const [a]=original,[b]=actual
  const issues:string[]=[]
  const changed=text.replace(/(?:更换|换|改变|改)[^，。；,;]{0,8}?(?:场景|背景|环境)/gu,'')
  const edit=/改|换|调成|变成|设为|变为|变色|上色|染|做成|变形|重塑|重绘|重新设计/u.test(changed)
  if(!edit && !/色调|配色|滤镜|单色|黑白|光照|逆光/u.test(text) && spread(a.color,b.color)>55)
    issues.push('颜色')
  const proportions=a.width*b.height/(a.height*b.width)
  if(!edit && !/视角|角度|侧面|斜侧|俯拍|仰拍|旋转|透视|裁切|特写/u.test(text) &&
    (proportions>1.2 || proportions<1/1.2 || Math.abs(a.fill-b.fill)>.14)) issues.push('外形')
  return issues.length ? ['主体'+issues.join('、')+'与原图有明显差异，请复核。'] : []
}

/** 仅输出固定提示或本机量测的尺寸。没有可靠证据时不下结论，交由视觉质检继续核对。 */
export async function checkFidelity(instruction:string,output:Buffer,source?:Buffer,variation=false):Promise<string[]> {
  const text=instruction.replace(/“[^”]*”|「[^」]*」|"[^"]*"|‘[^’]*’/gu,'')
  const square=/正方形(?!的?(?:海报|图像|画幅|画布|图片|构图|尺寸|比例))/u.test(text) &&
    !/(?:不要|不画|禁止|去掉|取消|不是|别).{0,8}正方形/u.test(text)
  const preserve=/(?:只|仅).{0,8}(?:背景|底色|底改|底换)|其他.{0,4}不变|(?:保持|保留|锁定)主体(?:不变|原样)/u.test(text)
  if(!square && !(source && (preserve || variation))) return []
  try {
    const current=await inspect(output)
    if(!current) return []
    const issues:string[]=[]
    if(square) {
      const rectangles=current.filter(shape=>shape.fill>.92)
      if(rectangles.length===1) {
        const {width,height}=rectangles[0]
        if(Math.abs(width-height)>Math.max(2,Math.min(width,height)*.04))
          issues.push('要求正方形，检测到矩形主体约 '+width+'×'+height+' 像素，请核对比例。')
      }
    }
    if(source && (preserve || variation)) {
      const previous=await inspect(source)
      if(previous) issues.push(...(variation?compareVariation(text,previous,current):compare(previous,current)))
    }
    return issues
  } catch {
    return []
  }
}
