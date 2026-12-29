import { agentSettingsPath } from './agent-settings.ts'
import { fields } from './memory.ts'

export const connectorsPath=agentSettingsPath+'/connectors'
export const ConnectorType={Http:10,Mcp:20} as const
export interface ConnectorChange {
  configVersion:number
  manifestHash:string
  enabled:string[]
}
export interface ConnectorList extends ConnectorChange {
  items:{id:string;label:string;typeCode:10|20;slots:number[];columns:string[];timeoutMs:number}[]
}

/** 管理端只能从已部署清单内勾选，地址和凭据从不进入浏览器或模型。 */
export function isConnectorChange(value:unknown):value is ConnectorChange {
  return fields(value,['configVersion','manifestHash','enabled']) &&
    typeof value.configVersion==='number' && Number.isInteger(value.configVersion) &&
    value.configVersion>0 && value.configVersion<=2147483647 &&
    typeof value.manifestHash==='string' && /^[a-f0-9]{64}$/u.test(value.manifestHash) &&
    Array.isArray(value.enabled) && value.enabled.length<=16 && new Set(value.enabled).size===value.enabled.length &&
    value.enabled.every(id=>typeof id==='string' && /^[a-z][a-z0-9_]{0,30}$/u.test(id))
}

/** 同时由后台和管理页执行。浏览器侧独立序列化，不依赖外部符号。 */
export function isConnectorList(value:unknown):value is ConnectorList {
  const object=(item:unknown,n:number):item is Record<string,unknown>=>
    !!item && typeof item==='object' && !Array.isArray(item) && Object.keys(item).length===n
  const label=(s:unknown)=>typeof s==='string' && /^[\p{Script=Han}a-zA-Z0-9]{1,24}$/u.test(s)
  const number=(v:unknown,low:number,high:number)=>typeof v==='number' && Number.isInteger(v) && v>=low && v<=high
  if(!object(value,4) || !number(value.configVersion,1,2147483647) || typeof value.manifestHash!=='string' ||
     !/^[a-f0-9]{64}$/u.test(value.manifestHash) || !Array.isArray(value.items) || value.items.length>16 ||
     !Array.isArray(value.enabled) || value.enabled.length>16 || value.enabled.length!==new Set(value.enabled).size) return false
  const ids=new Set<string>()
  for(const item of value.items) {
    if(!object(item,6) || typeof item.id!=='string' || !/^[a-z][a-z0-9_]{0,30}$/u.test(item.id) ||
       ids.has(item.id) || !label(item.label) || !number(item.timeoutMs,500,8000) ||
       item.typeCode!==10 && item.typeCode!==20 || !Array.isArray(item.slots) ||
       !item.slots.length || item.slots.length>2 || item.slots.some(i=>i!==10 && i!==20) ||
       new Set(item.slots).size!==item.slots.length || !Array.isArray(item.columns) || !item.columns.length ||
       item.columns.length>8 || !item.columns.every(label) || new Set(item.columns).size!==item.columns.length) return false
    ids.add(item.id)
  }
  return value.enabled.every(id=>typeof id==='string' && ids.has(id))
}
