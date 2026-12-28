import type {ImageInput} from '../../packages/contracts/image.ts'
import {inputDigest,sha256} from './image-builder.ts'

type RGB=readonly [number,number,number]
const colors:Readonly<Record<string,RGB>>={
  白:[255,255,255],黑:[0,0,0],灰:[128,128,128],浅灰:[235,235,235],深灰:[64,64,64],
  米白:[250,247,236],米:[245,235,212],红:[255,0,0],蓝:[0,0,255],绿:[0,255,0],黄:[255,255,0],
  粉:[255,192,203],淡粉:[252,212,228],浅粉:[252,212,228],淡蓝:[205,235,254],浅蓝:[205,235,254],
  天蓝:[135,206,235],淡绿:[212,246,222],浅绿:[212,246,222],淡黄:[255,248,205],浅黄:[255,248,205],
  紫:[128,0,128],淡紫:[231,217,255],浅紫:[231,217,255],橙:[255,165,0],
}

/** DeepSeek 已选择编辑原图。仅将整句可无损表达为单个背景色的指令转换为本地操作。 */
export function solidBackgroundColor(instruction:string):RGB|undefined {
  const text=instruction.trim().replace(/\s+/gu,'').replace(/[。！!]+$/u,'')
    .replace(/^(?:请帮我|请|帮我)?(?:只需要|只需|只要|仅需|仅|只)?(?:把|将)?(?:上(?:一)?张图?|这张图?|原图|图一|它|第[一二三四五六七八九十\d]+[张版]图?)?的?/u,'')
    .replace(/[,，。]?(?:其[他它](?:地方|内容|部分)?|主体|其余|其他都)(?:都|全部)?(?:保持原样|保持不变|不动|不变|不要动|不要改)$/u,'')
  const match=/^(?:(?:背景(?:颜色|色)?|底色)(?:替换成|替换为|更换为|变成|设置为|改成|改为|换成|换为|调成|设为|换|改)(?:纯)?([一-龥]{1,3}?|#[a-f\d]{6})色?(?:背景|底)?|(?:换成|改成|改为|换为|换|改)(?:纯)?([一-龥]{1,3}?|#[a-f\d]{6})色?(?:底|背景))$/iu.exec(text)
  if(!match) return
  const name=(match[1]??match[2]).replace(/色$/u,'')
  if(name.startsWith('#')) return [1,3,5].map(start=>parseInt(name.slice(start,start+2),16)) as [number,number,number]
  return colors[name]
}

/** 版本和确定的颜色同时绑定进幂等摘要。旧服务商请求的摘要保持原样。 */
export function localEdit(input:ImageInput,versions:string[]) {
  if(input.inputTypeCode!==20 || input.referenceAssetIds.length!==1 || versions.length!==1) return
  const rgb=solidBackgroundColor(input.instruction)
  if(rgb) return {rgb,fingerprint:sha256(JSON.stringify(['solid-background-v1',inputDigest(input,versions,true),rgb]))}
}
