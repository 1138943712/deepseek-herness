import type { PoolClient } from 'pg'
import { fields } from '../../packages/contracts/memory.ts'
import { workData } from '../../packages/contracts/workfile.ts'
import { activeRevision, policyCurrent, UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep } from './agent-settings-runtime.ts'
import { usageOf } from './chat-meter.ts'
import { blockedChat, modelStep } from './deepseek-chat.ts'
import { proposedCalls, type ToolMessage } from './read-tools.ts'
import { teamRuntime, type TeamContext } from './team-runtime.ts'
import { teamStep, type TeamModelOptions, type TeamResult } from './team-model.ts'
import type { ConnectorSend } from './connector-transport.ts'
import { chooseNext, flowCheckpoint, flowStatus, restoreFlow, type FlowDecision, type PairPlan } from './connector-flow.ts'
import { connectorPair, connectorQuestions, externalLabel } from './connector-intent.ts'
import { queryConnector, readMetrics, type Metrics } from './connector-client.ts'
import { authorizedConnector, connectorJson, connectorSlot, deployedConnectors, readConnectorKey } from './connector-manifest.ts'
export { connectorQuery } from './connector-intent.ts'

const choose=35,verify=36
const unavailable=connectorQuestions.access
const fileName='count_csv_rows'
const remoteName='read_metrics'
export interface Source {
  name:typeof fileName|typeof remoteName
  title:string
  labels:string[]
  hash:string
  permitted:(db:PoolClient)=>Promise<boolean>
  read:(authorize:()=>Promise<void>)=>Promise<Metrics>
}
interface Receipt {callId:string;name:string;hash:string;data:Metrics}

/** CSV 原文只在当前员工任务内解析，读回行数、列数及空白格数。任何单元格都不能指定工具或进入模型。 */
export function csvMetrics(text:string) {
  const csv=/^(?:请)?核对CSV行数[：:]?\r?\n([\s\S]+)$/iu.exec(text.trim())?.[1]
  if(!csv || csv.length>2000) return
  try {
    const {rows,columns}=workData().csv(new TextEncoder().encode(csv))
    if(columns.length<2 || columns.some(c=>!c.trim()) || new Set(columns).size!==columns.length) return
    return {数据行数:rows.length,列数:columns.length,空白格数:rows.flat().filter(s=>!s.trim()).length}
  } catch {return}
}
function resolve(context:TeamContext,send?:ConnectorSend,text=context.turn.text,label=externalLabel(text)):Source|undefined {
  const {turn,signal}=context
  if(!label) {
    if(!turn.policy?.tools.aggregate_data) return
    const data=csvMetrics(text)
    if(!data) return
    return {name:fileName,title:'CSV 表格核对',labels:Object.keys(data),hash:'csv-1',
      permitted:async()=>turn.policy?.tools.aggregate_data===true,
      read:async authorize=>{await authorize();return data}}
  }
  const manifest=deployedConnectors(),slot=connectorSlot()
  const entry=authorizedConnector(manifest,label,turn.binding,slot)
  if(!entry) return
  const token=readConnectorKey(manifest,entry)
  return {name:remoteName,title:entry.label,labels:entry.columns.map(c=>c.label),hash:manifest.hash,
    async permitted(db) {
      if(deployedConnectors().hash!==manifest.hash) return false
      const result=await db.query<{allowed:boolean}>('SELECT app.agent_connector_permitted($1,$2,$3,$4,$5) AS allowed',
        [turn.policy?.configVersion,manifest.hash,entry.id,slot,turn.binding.version])
      return result.rows[0]?.allowed===true
    },
    read:authorize=>queryConnector(entry,token,signal,authorize,send),
  }
}

export async function chooseConnector(options:TeamModelOptions,source:Source,authorize:()=>Promise<void>):Promise<TeamResult<Receipt>> {
  const {name,title,labels,hash}=source
  const tools=[{type:'function',function:{name,description:'核对本次授权范围内的指标，数据由网关提供。',
    parameters:{type:'object',properties:{},additionalProperties:false}}}]
  const result=await teamStep(options,'请原生调用本轮提供的只读工具一次，只传空对象。不得输出文字或请求原始材料。',
    JSON.stringify({title,labels}),tools)
  if(result.failure) return result
  const usage=usageOf(result)
  const calls=proposedCalls(result.value,options.key)
  if(result.value.content!=null && result.value.content!=='' || !calls || calls.length!==1 ||
     calls[0].name!==name || !fields(calls[0].args,[]) || blockedChat(calls[0].id,options.key))
    return {...usage,failure:'forbidden',diagnostic:'wrong_tool'}
  try {
    const data=await source.read(authorize)
    return {...usage,value:{callId:calls[0].id,name,hash,data}}
  } catch {
    // 保留已收到的模型用量。即使只读服务给出 500，也不能重发这次已经成功的模型调用。
    return {...usage,failure:options.signal.aborted?'cancelled':'unavailable'}
  }
}
export function checkReceipt(source:Source,saved:unknown,key:string):Receipt {
  if(!fields(saved,['callId','name','hash','data']) || saved.name!==source.name || saved.hash!==source.hash ||
     typeof saved.callId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(saved.callId) ||
     !fields(saved.data,source.labels) || blockedChat(JSON.stringify([saved.callId,saved.data]),key))
    throw new UnverifiedTask()
  const data=readMetrics(saved.data,{columns:source.labels.map(label=>({label,field:label}))})
  return {callId:saved.callId,name:source.name,hash:source.hash,data}
}

/** 核对时回传原生调用号与已验证字段。模型只能建议展示顺序，最终值和单位由本机按原回执渲染。 */
export async function presentMetrics(options:TeamModelOptions,source:Source,receipt:Receipt):Promise<TeamResult<string>> {
  const {key,request,signal,maxTokens,requestTimeoutMs}=options
  const {callId,name,data}=receipt
  const trace:ToolMessage[]=[
    {role:'assistant',content:null,tool_calls:[{id:callId,type:'function',function:{name,arguments:'{}'}}]},
    {role:'tool',tool_call_id:callId,content:JSON.stringify(data)},
  ]
  const result=await modelStep(key,[
    {role:'system',content:'按先总量后明细的顺序核对本轮工具返回的指标名。只输出 JSON 对象 {"order":["指标名"]}，每个指标名恰好一次，不得追加值、说明或请求其他工具。'},
    {role:'user',content:source.title},
  ],trace,[],signal,request,true,Math.min(500,maxTokens),requestTimeoutMs)
  const usage=usageOf(result)
  if(!result.msg) return {...usage,failure:result.failure??'unconfirmed'}
  const {msg}=result
  if(result.reason!=='stop' || msg.tool_calls!=null || typeof msg.content!=='string' || msg.content.length>2000)
    return {...usage,failure:'invalid_output'}
  let order=source.labels
  try {
    const parsed=connectorJson(msg.content)
    if(fields(parsed,['order']) && Array.isArray(parsed.order) && parsed.order.length===source.labels.length &&
       new Set(parsed.order).size===parsed.order.length && parsed.order.every(v=>typeof v==='string' && Object.hasOwn(data,v)))
      order=parsed.order
  } catch {return {...usage,failure:'invalid_output'}}
  const lines=order.map(label=>{
    const value=data[label]
    return label+'　'+(typeof value==='boolean'?(value?'是':'否'):value)
  })
  return {...usage,value:[source.title,...lines].join('\n')}
}

export async function runConnector(context:TeamContext,send?:ConnectorSend) {
  const {turn,store,signal,key}=context
  const {lease,policy,binding,eventKey}=turn
  if(!lease || !policy || !turn.source || !turn.verifySource || turn.recoveryVersion!==3 || turn.selected)
    return '请在当前工作区中单独发送只读文字查询。'
  const runtime=teamRuntime(context)
  if(turn.project || turn.task || turn.anchor!==undefined || turn.prior || turn.taskData || !turn.omitHistory ||
     turn.additional?.length || turn.refs.length || turn.sources?.length || turn.aspectRatio)
    return runtime.decline(unavailable,'forbidden')
  const query=connectorPair(turn.text)
  let source:Source|undefined,plan:PairPlan|undefined
  try {
    if(query) {
      if(!policy.tools.compare_data) return runtime.decline(unavailable,'forbidden')
      const [first,second]=query.sources.map((label,i)=>{
        if(query.kind==='remote') return resolve(context,send,'',label)
        const local=resolve(context,send,'核对CSV行数\n'+label)
        return local && {...local,title:i?'第二份 CSV':'第一份 CSV'}
      })
      if(first && second) {
        source=first
        plan={sources:[first,second],conditional:query.conditional}
      }
    } else source=resolve(context,send)
  } catch {return runtime.decline(unavailable,'forbidden')}
  if(!source) {
    if(!query && !externalLabel(turn.text) && !/^\s*(?:请)?核对CSV行数/iu.test(turn.text) || query?.kind==='csv' && policy.tools.aggregate_data)
      return runtime.decline(connectorQuestions.source,'missing_context')
    return runtime.decline(unavailable,'forbidden')
  }
  const target=source
  const permitted=async(db:PoolClient)=>await target.permitted(db) && (!plan || await plan.sources[1].permitted(db))
  if(!await store.transaction(binding,permitted)) return runtime.decline(unavailable,'forbidden')
  if(plan && (target.labels.length!==plan.sources[1].labels.length ||
     plan.sources[1].labels.some(label=>!target.labels.includes(label))))
    return runtime.decline(connectorQuestions.scope,'missing_context')
  const step=runtime.position().step
  if(lease.step!==step || step===1 && lease.checkpoint!==undefined) throw new UnverifiedTask()
  async function authorize() {
    signal.throwIfAborted()
    await turn.verifySource?.()
    await store.transaction(binding,async db=>{
      if(!await permitted(db) || !await policyCurrent(db,turn) ||
         lease?.revision!==await activeRevision(db,binding.employeeId)) throw new UnverifiedTask()
      const row=await db.query(`SELECT 1 FROM app.agent_run WHERE employee_id=$1 AND event_key=$2
        AND execution_id=$3 AND stage_code=20 AND step_no=$4 AND lease_until>clock_timestamp()
        AND recover_until>clock_timestamp()`,[binding.employeeId,eventKey,lease?.owner,lease?.step])
      if(row.rowCount!==1) throw new UnverifiedTask()
    })
    signal.throwIfAborted()
  }
  if(plan) {
    const pair=plan
    if(policy.maxSteps<4) return runtime.decline('两份来源逐步查询和核对需要预留四步，当前模型请求上限不足。')
    while(lease.step<=4) {
      const batches=restoreFlow(pair,lease.checkpoint,lease.step,key)
      const {tools,answer}=flowStatus(pair,batches)
      if(answer) throw new UnverifiedTask()
      const result=await runtime.batch<FlowDecision>(batches.map(()=>choose),[{
        template:tools.length?choose:verify,operation:tools.length?450:460,
        run:o=>chooseNext(o,pair,batches,authorize),
      }],async([decision],db,[number])=>{
        if(!await permitted(db)) throw new UnverifiedTask()
        if('answer' in decision) return decision
        for(const {name} of decision.batch)
          await recordAgentStep(db,eventKey,number,'tool',undefined,name==='compare_metrics'?'compare_data':target.name===fileName?'aggregate_data':undefined)
        const next=[...batches,decision.batch]
        const {answer}=flowStatus(pair,next)
        return answer?{answer}:{checkpoint:flowCheckpoint(pair,next)}
      })
      if(result) return result
    }
    throw new UnverifiedTask()
  }
  if(policy.maxSteps<2) return runtime.decline('本次查询需要两步，当前模型请求上限不足。')
  if(step!==1 && step!==2) throw new UnverifiedTask()
  if(step===1) {
    await runtime.batch<Receipt>([],[{template:choose,operation:450,run:o=>chooseConnector(o,target,authorize)}],
      async([receipt],db,[number])=>{
        if(!await target.permitted(db)) throw new UnverifiedTask()
        const checkpoint=checkReceipt(target,receipt,key)
        await recordAgentStep(db,eventKey,number,'tool',undefined,target.name===fileName?'aggregate_data':undefined)
        return {checkpoint}
      })
  }
  const receipt=checkReceipt(target,lease.checkpoint,key)
  const result=await runtime.batch<string>([choose],[{template:verify,operation:460,run:async o=>{
    await authorize()
    return presentMetrics(o,target,receipt)
  }}],async([answer],db)=>{
    if(!await target.permitted(db)) throw new UnverifiedTask()
    return {answer}
  })
  if(!result) throw new UnverifiedTask()
  return result
}
