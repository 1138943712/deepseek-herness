import { count, record } from './deepseek.ts'

/** 仅供网关结算，禁止放进模型上下文、工作区消息、审计详情和管理摘要。 */
export interface Usage {
  inputTokens:number|null
  outputTokens:number|null
  meter?:{
    providerRequestId?:string
    hit?:number
    miss?:number
    priceVersion?:10|20
    estimatedCost?:string
  }
}

export function usageOf({inputTokens,outputTokens,meter}:Usage):Usage {
  return meter?{inputTokens,outputTokens,meter}:{inputTokens,outputTokens}
}

// 依据国务院办公厅公布的放假区间。服务商规定周末全天空闲，含调休上班的周末。
const holidays:Record<number,number[][]>={
  2026:[[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]],
  2027:[[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]],
}

/** 2026-12-29 价格快照。用发出请求的时刻，时区固定 UTC+8，避开宿主本地时区。 */
export function flashRate(started:number):10|20|undefined {
  const date=new Date(started+8*3600_000)
  const ranges=holidays[date.getUTCFullYear()]
  if(!ranges) return
  const day=date.getUTCDay(),hour=date.getUTCHours()
  const key=100*(date.getUTCMonth()+1)+date.getUTCDate()
  if(day===0 || day===6 || ranges.some(([a,b])=>key>=a && key<=b)) return 10
  return (hour>=9 && hour<12 || hour>=14 && hour<18)?20:10
}

function tokens(value:unknown) {
  const n=count(value)
  return n!==null && n<=2147483647?n:null
}

/** 保留可核实的部分计数。拆分不全或矛盾时不推算，绝不把模型正文或自报 cost 当作账单。 */
export function meterFlash(payload:Record<string,unknown>,started:number,key:string):Usage {
  const raw=record(payload.usage)?payload.usage:{}
  const inputTokens=tokens(raw.prompt_tokens),outputTokens=tokens(raw.completion_tokens)
  const meter:NonNullable<Usage['meter']>={}
  const id=payload.id
  if(typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(id) && !/^sk[-_]/iu.test(id) && !id.includes(key))
    meter.providerRequestId=id
  const hit=tokens(raw.prompt_cache_hit_tokens),miss=tokens(raw.prompt_cache_miss_tokens)
  const detail=raw.prompt_tokens_details
  if(hit!==null && miss!==null && hit+miss===inputTokens &&
    (detail==null || record(detail) && (!Object.hasOwn(detail,'cached_tokens') || detail.cached_tokens===hit))) {
    meter.hit=hit
    meter.miss=miss
    const version=flashRate(started)
    if(version && outputTokens!==null && (!Object.hasOwn(raw,'total_tokens') || raw.total_tokens===inputTokens+outputTokens)) {
      // 每百万 token 命中/未命中/输出为 2、100、400 分，高峰翻倍。全程整数，输出十位小数。
      const cents=(2n*BigInt(hit)+100n*BigInt(miss)+400n*BigInt(outputTokens))*(version===20?2n:1n)
      const digits=String(cents).padStart(9,'0')
      meter.priceVersion=version
      meter.estimatedCost=digits.slice(0,-8)+'.'+digits.slice(-8)+'00'
    }
  }
  return usageOf({inputTokens,outputTokens,meter:Object.keys(meter).length?meter:undefined})
}
