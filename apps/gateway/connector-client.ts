import { ConnectorType } from '../../packages/contracts/connectors.ts'
import { fields, record } from '../../packages/contracts/memory.ts'
import { connectorJson, type Connector } from './connector-manifest.ts'
import { sendConnector, type ConnectorRequest, type ConnectorSend } from './connector-transport.ts'

export type Metrics=Record<string,number|boolean|string>
const protocol='2025-06-18'
const reject=()=>Error('无法核实只读工具回执')
const media=/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/iu

/** 模型只接收清单内的短标签、布尔值和聚合数字。小数须由上游提供十进制字符串。 */
export function readMetrics(source:unknown,item:Pick<Connector,'columns'>):Metrics {
  if(!record(source)) throw reject()
  const out:Metrics={}
  for(const {field,label} of item.columns) {
    if(!Object.hasOwn(source,field)) throw reject()
    const value=source[field]
    if(typeof value==='boolean' || typeof value==='number' && Number.isSafeInteger(value) && Math.abs(value)<1e9 ||
       typeof value==='string' && /^-?(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/u.test(value)) out[label]=value
    else throw reject()
  }
  return out
}
function verifyList(result:Record<string,unknown>,target:string|null) {
  if(result.nextCursor!==undefined || !Array.isArray(result.tools) || result.tools.length>64) throw reject()
  const matches=result.tools.filter(tool=>record(tool) && tool.name===target)
  if(matches.length!==1) throw reject()
  const {annotations,inputSchema}=matches[0]
  if(!record(annotations) || annotations.readOnlyHint!==true || annotations.destructiveHint!==false ||
      !record(inputSchema) || inputSchema.type!=='object' || !fields(inputSchema.properties,[]) ||
      inputSchema.additionalProperties!==false || inputSchema.required!==undefined &&
        (!Array.isArray(inputSchema.required) || inputSchema.required.length)) throw reject()
}
export async function queryConnector(item:Connector,token:string,signal:AbortSignal,
  authorize:()=>Promise<void>,send:ConnectorSend=sendConnector) {
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(item.timeoutMs)])
  const url=item.url
  let session:string|undefined
  async function invoke(data:ConnectorRequest,notification=false) {
    timeout.throwIfAborted()
    await authorize()
    timeout.throwIfAborted()
    const response=await send(data,timeout)
    timeout.throwIfAborted()
    if(response.session!==undefined) {
      if(!/^[A-Za-z0-9._~-]{1,128}$/u.test(response.session) ||
        response.session!==session && ('protocol' in data || !data.json)) throw reject()
      session=response.session
    }
    if(notification) {
      if(response.status!==202 || response.body!=='') throw reject()
      return
    }
    if(response.status!==200 || !media.test(response.media??'')) throw reject()
    return connectorJson(response.body)
  }
  async function rpc(id:number,method:string,params:object) {
    const value=await invoke({url,token,...(id>1?{session,protocol}:{}),json:{id,jsonrpc:'2.0',method,params}})
    if(!fields(value,['jsonrpc','id','result']) || value.jsonrpc!=='2.0' || value.id!==id || !record(value.result)) throw reject()
    return value.result
  }
  if(item.typeCode===ConnectorType.Http) return readMetrics(await invoke({url,token}),item)
  const info=await rpc(1,'initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'dsh-readonly',version:'1.0'}})
  if(info.protocolVersion!==protocol || !record(info.capabilities) || !record(info.capabilities.tools)) throw reject()
  await invoke({url,token,session,protocol,json:{jsonrpc:'2.0',method:'notifications/initialized'}},true)
  verifyList(await rpc(2,'tools/list',{}),item.remoteTool)
  const result=await rpc(3,'tools/call',{name:item.remoteTool,arguments:{}})
  if(result.isError!==undefined && result.isError!==false) throw reject()
  return readMetrics(result.structuredContent,item)
}
