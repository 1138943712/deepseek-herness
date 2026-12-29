import { Resolver } from 'node:dns/promises'
import { request } from 'node:https'
import { isIPv4 } from 'node:net'
import { once } from 'node:events'
import { TLSSocket } from 'node:tls'
import { publicEndpoint } from './connector-manifest.ts'

/** 只接入公网 IPv4 服务，不使用环境代理或主机覆盖，不接受 IP 字面量、双栈自动回退及特殊用途地址。 */
export function publicAddress(address:string) {
  if(!isIPv4(address)) return false
  const [a,b,c]=address.split('.').map(Number)
  return !(a===0 || a===10 || a===127 || a>=224 ||
    a===100 && b>=64 && b<=127 || a===169 && b===254 || a===172 && b>=16 && b<=31 ||
    a===192 && (b===0 || b===168 || b===88 && c===99 || b===31 && c===196 || b===52 && c===193 || b===175 && c===48) ||
    a===198 && (b===18 || b===19 || b===51 && c===100) || a===203 && b===0 && c===113 ||
    address==='168.63.129.16')
}
const unavailable=()=>Error('外部只读工具暂不可用')
async function address(host:string,signal:AbortSignal) {
  signal.throwIfAborted()
  const resolver=new Resolver({timeout:1500,tries:1})
  const cancel=()=>resolver.cancel()
  signal.addEventListener('abort',cancel,{once:true})
  try {
    const all=await resolver.resolve4(host+'.')
    if(!all.length || !all.every(publicAddress)) throw unavailable()
    return all[0]
  } finally {signal.removeEventListener('abort',cancel)}
}
export interface ConnectorRequest {
  url:string
  token:string
  json?:object
  session?:string
  protocol?:string
}
export interface ConnectorResponse {
  status:number|undefined
  media?:string
  session?:string
  body:string
}
export type ConnectorSend=(data:ConnectorRequest,signal:AbortSignal)=>Promise<ConnectorResponse>

/** 每个请求单独建连，锁定一次已验证的解析结果。握手与对端地址检查通过后才写入令牌。 */
export const sendConnector:ConnectorSend=async({url,token,json,session,protocol},signal)=>{
  const endpoint=publicEndpoint(url)
  const ip=await address(endpoint.hostname,signal)
  signal.throwIfAborted()
  const body=json?Buffer.from(JSON.stringify(json)):undefined
  const req=request({
    hostname:ip,servername:endpoint.hostname,family:4,path:endpoint.pathname,method:body?'POST':'GET',
    agent:false,rejectUnauthorized:true,signal,maxHeaderSize:8192,
    headers:{
      Host:endpoint.hostname,Authorization:'Bearer '+token,Accept:body?'application/json, text/event-stream':'application/json',
      ...(body?{'Content-Type':'application/json','Content-Length':body.length}:{}),
      ...(session?{'Mcp-Session-Id':session}:{}),...(protocol?{'MCP-Protocol-Version':protocol}:{}),
    },
  })
  // 连接错误始终转换为不含目标、令牌及第三方提示的固定错误。
  req.on('error',()=>req.destroy())
  try {
    const [socket]=await once(req,'socket',{signal})
    if(!(socket instanceof TLSSocket)) throw unavailable()
    await once(socket,'secureConnect',{signal})
    if(!socket.authorized || socket.remoteAddress!==ip || !publicAddress(socket.remoteAddress)) throw unavailable()
    signal.throwIfAborted()
    const response=once(req,'response',{signal})
    req.end(body)
    const [res]=await response
    if(res.statusCode!==200 && res.statusCode!==202 || res.headers['content-encoding'] ||
       (res.headersDistinct['mcp-session-id']??[]).length>1 || (res.headersDistinct['content-type']??[]).length>1 ||
       Number(res.headers['content-length']??0)>65536) throw unavailable()
    const chunks:Buffer[]=[]
    let size=0
    for await(const part of res) {
      size+=part.length
      if(size>65536) throw unavailable()
      chunks.push(part)
    }
    if(!res.complete) throw unavailable()
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
    return {status:res.statusCode,media:res.headers['content-type'],session:res.headers['mcp-session-id'],body:raw}
  } catch {throw unavailable()}
  finally {req.destroy()}
}
