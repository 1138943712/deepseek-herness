import { fields, record } from '../../packages/contracts/memory.ts'
import { endpoint } from './deepseek.ts'

// 只承认与 HTTP 状态一致的短暂拒绝。不能从自然语言、用量缺失或单独的网关错误推断失败。
const temporary=new Map<number,readonly string[]>([
  [429,['rate_limit_error','rate_limit_exceeded','rate_limit_reached','too_many_requests']],
  [500,['internal_error','internal_server_error','server_error']],
  [503,['server_overloaded','overloaded_error','service_unavailable','server_busy']],
])
const maxBytes=8192

function confirmed(text:string,codes:readonly string[]) {
  const data:unknown=JSON.parse(text)
  if(!fields(data,['error']) || !record(data.error)) return false
  const error=data.error
  const keys=Object.keys(error)
  if(keys.some(key=>!['type','code','message','param'].includes(key)) || error.param!=null ||
    error.message!==undefined && (typeof error.message!=='string' || !error.message.trim())) return false
  // 两层结构均无嵌套材料。排除字符串中的冒号后，额外的键意味着有重复或转义同名字段。
  if(text.replace(/"(?:[^"\\]|\\.)*"/gu,'').split(':').length!==keys.length+2) return false
  const tags=[error.type,error.code].filter(tag=>tag!=null)
  return tags.length>0 && tags.every(tag=>typeof tag==='string' && codes.includes(tag))
}

/** 超出可等待范围的提示不能截短后提前发送。日期须为规范 HTTP 日期，不接受宽松日期转换。 */
export function providerDelay(header:string|null,now=Date.now()) {
  if(header===null) return 1000
  let delay:number
  if(/^\d+$/u.test(header)) delay=Number(header)*1000
  else {
    const at=Date.parse(header)
    if(!Number.isFinite(at) || new Date(at).toUTCString()!==header) return
    delay=at-now
  }
  if(delay<=30000) return Math.max(delay,1000)
}

/** 在原请求期限内限量读取一次错误体，不克隆流。仅返回延迟毫秒数，是否有预算由协作执行器判断。 */
export async function teamRetryAfter(response:Response,signal:AbortSignal) {
  const codes=temporary.get(response.status)
  const length=response.headers.get('content-length')
  if(!codes || response.redirected || response.url && response.url!==endpoint || !response.body ||
    response.bodyUsed || signal.aborted ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(response.headers.get('content-type')??'') ||
    length!==null && (!/^\d+$/u.test(length) || Number(length)>maxBytes)) return
  const reader=response.body.getReader()
  const bytes=new Uint8Array(maxBytes)
  let size=0,complete=false,stopped=false
  const stop=()=>{
    if(stopped) return
    stopped=true
    // 取消会立即结束挂起的 read。底层取消可能失败或一直未返回，此时始终按缺失证据处理。
    void reader.cancel().catch(()=>{stopped=true})
  }
  const timeout=setTimeout(stop,1500)
  signal.addEventListener('abort',stop,{once:true})
  try {
    while(!stopped) {
      const {done,value}=await reader.read()
      if(done) {
        complete=true
        break
      }
      if(!value.byteLength || size+value.byteLength>maxBytes) return
      bytes.set(value,size)
      size+=value.byteLength
    }
    // fetch 已解压时，Content-Length 只代表传输大小，解压后的大小仍受 maxBytes 限制。
    const compressed=/^(?:gzip|deflate|br|zstd)$/iu.test(response.headers.get('content-encoding')??'')
    if(stopped || signal.aborted || !complete || length!==null && !compressed && size!==Number(length)) return
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size))
    if(confirmed(raw,codes)) return providerDelay(response.headers.get('retry-after'))
  } catch {
    // 断流、编码或 JSON 异常均不足以授权一次新的付费请求。
    return
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort',stop)
    if(!complete) stop()
    reader.releaseLock()
  }
}
