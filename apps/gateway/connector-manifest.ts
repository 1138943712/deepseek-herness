import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isIP } from 'node:net'
import { ConnectorType, isConnectorList, type ConnectorList } from '../../packages/contracts/connectors.ts'
import { fields, record } from '../../packages/contracts/memory.ts'
import type { Binding } from './store.ts'

interface Grant {slotCode:10|20;employeeId:string;authVersion:number}
interface Column {field:string;label:string}
export interface Connector {
  id:string
  label:string
  typeCode:10|20
  url:string
  remoteTool:string|null
  timeoutMs:number
  grants:Grant[]
  columns:Column[]
}
export interface Manifest {hash:string;items:Connector[]}
const names=/^[a-z][a-z0-9_]{0,30}$/u
const caption=/^[\p{Script=Han}a-zA-Z0-9]{1,24}$/u
const reserved=new Set(['constructor','prototype','__proto__'])
const bad=()=>Error('只读工具配置或响应无效')

/** 必须是独立 JSON 文档。比较语法键数和解析后实际键数，拒绝重复或转义同名键。 */
export function connectorJson(text:string):unknown {
  if(Buffer.byteLength(text)>65536) throw bad()
  let depth=0,keys=0
  for(const ch of text.replace(/"(?:[^"\\]|\\.)*"/gu,'')) {
    if(ch==='{' || ch==='[') depth++
    if(ch==='}' || ch===']') depth--
    if(depth>12 || depth<0) throw bad()
    if(ch===':') keys++
  }
  let doc:unknown
  try {
    doc=JSON.parse(text,(_key:string,value:unknown)=>{
      if(record(value)) {
        for(const k of Object.keys(value)) {
          if(reserved.has(k)) throw bad()
          keys--
        }
      }
      return value
    })
  } catch {throw bad()}
  if(keys!==0) throw bad()
  return doc
}

/** 首版只允许公网域名、默认 HTTPS 端口和固定路径。实际连接另行锁定已验证的公网 IP。 */
export function publicEndpoint(raw:unknown):URL {
  if(typeof raw!=='string' || raw.length>400 || !/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9._~/-]*$/u.test(raw)) throw bad()
  const url=new URL(raw)
  if(url.href!==raw || isIP(url.hostname) || url.hostname.length>253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(url.hostname) ||
    /\.(?:local|test|localhost|internal|home|lan|arpa|onion|invalid)$/u.test(url.hostname) ||
    url.pathname.includes('//')) throw bad()
  return url
}
function grant(value:unknown):value is Grant {
  return fields(value,['slotCode','employeeId','authVersion']) && (value.slotCode===10 || value.slotCode===20) &&
    typeof value.employeeId==='string' && /^[1-9]\d{0,18}$/u.test(value.employeeId) &&
    typeof value.authVersion==='number' && Number.isInteger(value.authVersion) && value.authVersion>0 && value.authVersion<=2147483647
}
function column(value:unknown):value is Column {
  return fields(value,['field','label']) && typeof value.field==='string' &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,30}$/u.test(value.field) && !reserved.has(value.field) &&
    typeof value.label==='string' && caption.test(value.label)
}
function valid(value:unknown):value is Connector {
  if(!fields(value,['id','label','typeCode','url','remoteTool','timeoutMs','grants','columns']) ||
     typeof value.id!=='string' || !names.test(value.id) || reserved.has(value.id) ||
     typeof value.label!=='string' || !caption.test(value.label) ||
     typeof value.timeoutMs!=='number' || !Number.isInteger(value.timeoutMs) || value.timeoutMs<500 || value.timeoutMs>8000 ||
     !Array.isArray(value.grants) || !value.grants.length || value.grants.length>2 || !value.grants.every(grant) ||
     new Set(value.grants.map(g=>g.slotCode)).size!==value.grants.length ||
     new Set(value.grants.map(g=>g.employeeId)).size!==value.grants.length ||
     !Array.isArray(value.columns) || !value.columns.length || value.columns.length>8 || !value.columns.every(column) ||
     new Set(value.columns.map(c=>c.field)).size!==value.columns.length ||
     new Set(value.columns.map(c=>c.label)).size!==value.columns.length) return false
  publicEndpoint(value.url)
  return value.typeCode===ConnectorType.Http ? value.remoteTool===null :
    value.typeCode===ConnectorType.Mcp && typeof value.remoteTool==='string' &&
    /^(?:get|list|read|query)_[a-z0-9_]{1,48}$/u.test(value.remoteTool)
}
export function parseManifest(raw:string):Manifest {
  const items=connectorJson(raw)
  if(!Array.isArray(items) || items.length>16 || !items.every(valid) ||
     new Set(items.map(m=>m.id)).size!==items.length || new Set(items.map(m=>m.label)).size!==items.length) throw bad()
  return {hash:createHash('sha256').update(raw).digest('hex'),items}
}
const file='/run/secrets/agent_connectors'
function contents(path:string) {
  const stat=statSync(path)
  if(!stat.isFile() || stat.size>65536) throw bad()
  return readFileSync(path,'utf8')
}
export function deployedConnectors() {
  if(!existsSync(file)) return parseManifest('[]')
  return parseManifest(contents(file))
}
export function connectorSlot() {
  const slot=process.env.PILOT_SLOT
  if(slot==='a') return 10
  if(slot==='b') return 20
  throw bad()
}
export function authorizedConnector(manifest:Manifest,label:string,binding:Binding,slot:number) {
  return manifest.items.find(item=>item.label===label && item.grants.some(g=>
    g.slotCode===slot && g.employeeId===binding.employeeId && g.authVersion===binding.version))
}
/** 每个工作区只挂载本人的只读令牌。摘要同时绑定清单，换域名或换字段时不可沿用旧令牌。 */
export function readConnectorKey(manifest:Manifest,item:Connector) {
  const config=connectorJson(contents('/run/secrets/connector_tokens'))
  if(!fields(config,['manifestHash','tokens']) || config.manifestHash!==manifest.hash ||
     !record(config.tokens) || !Object.hasOwn(config.tokens,item.id)) throw bad()
  const token=config.tokens[item.id]
  if(typeof token!=='string' || !/^[a-zA-Z0-9_.~-]{16,1024}$/u.test(token)) throw bad()
  return token
}
export function connectorView(manifest:Manifest,row:unknown):ConnectorList {
  if(!fields(row,['configVersion','manifestHash','enabled']) || !Array.isArray(row.enabled) ||
     row.manifestHash!==null && (typeof row.manifestHash!=='string' || !/^[a-f0-9]{64}$/u.test(row.manifestHash))) throw bad()
  const view={
    configVersion:row.configVersion,manifestHash:manifest.hash,enabled:row.manifestHash===manifest.hash?row.enabled:[],
    items:manifest.items.map(({id,label,typeCode,grants,columns,timeoutMs})=>
      ({id,label,typeCode,slots:grants.map(g=>g.slotCode),columns:columns.map(c=>c.label),timeoutMs})),
  }
  if(!isConnectorList(view)) throw bad()
  return view
}
