import type { IncomingMessage, ServerResponse } from 'node:http'
import { fields, record } from '../../packages/contracts/memory.ts'
import { isTaskToolName } from '../../packages/contracts/task-tools.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import type { AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { parseTask, rosterInput } from './task-context.ts'
import { taskPlan, taskPolicies } from './task-tools.ts'
import { computeTool, permitsTool, toolCatalog } from './tool-center.ts'
import { readAgentPolicy } from './agent-settings-runtime.ts'
import { readInput } from './memory-api.ts'
import { Rejected, type Binding, type Store } from './store.ts'

export const mcpPath='/api/v1/agent-tools/mcp'
const protocolVersion='2025-06-18'
const inputSchema={type:'object',required:['text'],properties:{
  text:{type:'string',minLength:1,maxLength:2000,description:'本次需处理的完整清单或算式及要求，不会读取对话。'},
},additionalProperties:false}

/** 无状态 MCP。只受理当前客户端提供的纯计算材料，没有会话、记忆、文件或外部服务句柄。 */
export function toolRpc(body:unknown,policy:AgentPolicy) {
  const jsonrpc='2.0'
  const id=record(body) && (typeof body.id==='string' && body.id.length<=128 || Number.isSafeInteger(body.id))?body.id:null
  const error=(code:number,message:string)=>({jsonrpc,id,error:{code,message}})
  if(!record(body) || body.jsonrpc!==jsonrpc || typeof body.method!=='string' ||
    Object.keys(body).some(key=>!['jsonrpc','id','method','params'].includes(key))) return error(-32600,'无效请求')
  if(!('id' in body) && body.method.startsWith('notifications/')) return
  if(id===null) return error(-32600,'请求编号无效')
  const params=body.params===undefined?{}:body.params
  if(!record(params)) return error(-32602,'参数格式错误')
  const {_meta,...args}=params
  switch(body.method) {
    case 'initialize':
      if(typeof args.protocolVersion!=='string' || !record(args.clientInfo) || !record(args.capabilities))
        return error(-32602,'初始化参数无效')
      return {jsonrpc,id,result:{protocolVersion,capabilities:{tools:{listChanged:false}},
        serverInfo:{name:'dsh-workspace-calculations',version:'1.0.0'}}}
    case 'ping':return {jsonrpc,id,result:{}}
    case 'tools/list': {
      if(!fields(args,[])) return error(-32602,'无需分页参数')
      const tools=toolCatalog.flatMap(({name,label})=>isTaskToolName(name) && permitsTool(policy,name)?
        [{name,title:label,description:taskPolicies[name].description,inputSchema,
          annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}}]:[])
      return {jsonrpc,id,result:{tools}}
    }
    case 'tools/call': {
      if(!fields(args,['name','arguments']) || !isTaskToolName(args.name) || !permitsTool(policy,args.name))
        return error(-32602,'工具不可用')
      const input=args.arguments
      if(!fields(input,['text']) || typeof input.text!=='string' || !input.text.trim() ||
        input.text.length>2000 || rosterInput(input.text)) return error(-32602,'请提供完整清单或算式')
      const task=parseTask([input.text])
      if(!task || task.clarify || task.awaitingDuplicate || !['new','calculate','compare'].includes(task.intent) ||
        !taskPlan(input.text,task.input).includes(args.name)) return error(-32602,'材料与工具不匹配')
      try {
        const result=computeTool(policy,args.name,task.input,input.text)
        return {jsonrpc,id,result:{content:[{type:'text',text:JSON.stringify(result)}],isError:'clarify' in result}}
      } catch {
        return {jsonrpc,id,result:{content:[{type:'text',text:'计算未完成，请核对输入'}],isError:true}}
      }
    }
    default:return error(-32601,'不支持此方法')
  }
}

export async function handleToolRpc(req:IncomingMessage,res:ServerResponse,db:Store,binding:Binding) {
  if(req.method!=='POST') return void res.writeHead(405,{Allow:'POST'}).end()
  const version=req.headers['mcp-protocol-version']
  if(version && version!==protocolVersion) throw new Rejected(Reason.InvalidField)
  const body=await readInput(req)
  const result=await db.transaction(binding,async client=>toolRpc(body,await readAgentPolicy(client)))
  if(!result) return void res.writeHead(202).end()
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(result))
}
