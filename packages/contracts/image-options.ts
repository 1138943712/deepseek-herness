/** GPT Image 2.6 支持的画幅及数据库稳定整数码，按宽高比表示。 */
export const aspectCodes = {
  '1:1':10, '16:9':20, '9:16':30, '4:3':40, '3:4':50, '3:2':60, '2:3':70,
  '5:4':80, '4:5':90, '2:1':100, '1:2':110, '21:9':120, '9:21':130,
} as const
export type AspectRatio = keyof typeof aspectCodes
export function isAspectRatio(value:unknown): value is AspectRatio {
  return typeof value==='string' && Object.hasOwn(aspectCodes,value)
}

/** 仅未指定画幅的旧任务默认使用方图。未知码不能被静默替换。 */
export function aspectOf(code:number):AspectRatio {
  const value=Object.keys(aspectCodes).find(ratio=>isAspectRatio(ratio) && aspectCodes[ratio]===code)
  if(!isAspectRatio(value)) throw Error('画幅编码无效')
  return value
}

/** 工作区单次请求的参考图上限，包含主图。 */
export const maxReferences=3
