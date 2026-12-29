import { fields } from '../../packages/contracts/memory.ts'
import { UnverifiedTask } from './agent-recovery.ts'
import { usageOf } from './chat-meter.ts'
import type { Source } from './connector-agent.ts'
import { readMetrics, type Metrics } from './connector-client.ts'
import { connectorQuestions } from './connector-intent.ts'
import { connectorJson } from './connector-manifest.ts'
import { blockedChat, modelStep } from './deepseek-chat.ts'
import { digest } from './memory-store.ts'
import { proposedCalls, type ToolMessage } from './read-tools.ts'
import { amount, decimal } from './task-data-decimal.ts'
import type { TeamModelOptions, TeamResult } from './team-model.ts'

export interface PairPlan {sources:[Source,Source];conditional:boolean}
const readers=['read_first','read_second'] as const
type Reader=typeof readers[number]
type Operation=Reader|'compare_metrics'
type RecordOfCall={id:string;name:Operation;data:Metrics}
type Receipt=RecordOfCall[]
export type FlowDecision={answer:string}|{batch:Receipt}
const values=(batches:Receipt[],name:Operation)=>batches.flat().find(c=>c.name===name)?.data
const valueText=(value:Metrics[string])=>typeof value==='boolean'?(value?'是':'否'):String(value)
const sourceIndex=(name:Operation)=>name==='read_first'?0:1

/** 只核对是否存在记录，各类计数的值可以不同。金额为零不表示无记录。 */
function recordPresence(data:Metrics) {
  let present:boolean|undefined
  if(Object.hasOwn(data,'有数据')) {
    if(typeof data.有数据!=='boolean') return 'invalid'
    present=data.有数据
  }
  for(const label of ['数据行数','记录数','笔数']) {
    if(!Object.hasOwn(data,label)) continue
    const count=String(data[label])
    if(!/^(?:-?0|[1-9]\d*)(?:\.0+)?$/u.test(count)) return 'invalid'
    const positive=Number(count)>0
    if(present!==undefined && present!==positive) return 'invalid'
    present=positive
  }
  return present===false?'empty':'continue'
}

/** 固定按原提问顺序相减，实际读取顺序由模型选择。布尔值只报告是否相同。 */
export function differences(first:Metrics,second:Metrics) {
  if(!fields(second,Object.keys(first))) return
  const result:Metrics={}
  for(const [key,left] of Object.entries(first)) {
    const right=second[key]
    if(typeof left==='boolean' || typeof right==='boolean') {
      if(typeof left!==typeof right) return
      result[key]=left===right
    } else result[key]=decimal(amount(String(left))-amount(String(right)))
  }
  return result
}

export function flowStatus(plan:PairPlan,batches:Receipt[]):{tools:Operation[];answer?:string} {
  const left=values(batches,'read_first'),right=values(batches,'read_second')
  if(plan.conditional && left) {
    const presence=recordPresence(left)
    if(presence==='invalid') return {tools:[],
      answer:plan.sources[0].title+' 的记录数或有数据标记异常，无法确认是否有记录，未查询第二个来源。'}
    if(presence==='empty') return {tools:[],
      answer:plan.sources[0].title+' 返回空记录，按条件停止，未查询第二个来源。'}
  }
  if(!left || !right) return {tools:readers.filter((name,i)=>!values(batches,name) && (!plan.conditional || !i || left))}
  if(!differences(left,right)) return {tools:[],answer:connectorQuestions.scope}
  return {tools:values(batches,'compare_metrics')?[]:['compare_metrics']}
}

function render(plan:PairPlan,batches:Receipt[]) {
  const [a,b]=plan.sources
  const x=values(batches,'read_first'),y=values(batches,'read_second'),delta=values(batches,'compare_metrics')
  if(!x || !y || !delta) throw new UnverifiedTask()
  const lines=a.labels.map(k=>{
    const diff=delta[k],label=typeof diff==='boolean'?(diff?'相同':'不同'):'差值 '+diff
    return k+'　'+valueText(x[k])+' / '+valueText(y[k])+'　'+label
  })
  return [a.title+' / '+b.title+'（前者减后者）',...lines].join('\n')
}

/** 由原消息和当前授权重建目录。检查每步当时可用的工具、批内唯一性、数据形态和派生结果。 */
const sourceHash=(source:Source)=>digest('connector-pair-1',source.hash,source.name,source.title,...source.labels)
export function flowCheckpoint(plan:PairPlan,batches:Receipt[]) {
  return {version:1,hashes:plan.sources.map(sourceHash),conditional:plan.conditional,batches}
}
export function restoreFlow(plan:PairPlan,saved:unknown,step:number,key:string) {
  if(step===1 && saved===undefined) return []
  if(!fields(saved,['version','hashes','conditional','batches']) || saved.version!==1 ||
     saved.conditional!==plan.conditional || !Array.isArray(saved.hashes) || saved.hashes.length!==2 ||
     sourceHash(plan.sources[0])!==saved.hashes[0] || sourceHash(plan.sources[1])!==saved.hashes[1] ||
     !Array.isArray(saved.batches) || saved.batches.length!==step-1 || step<2 || step>4 ||
     blockedChat(JSON.stringify(saved.batches),key)) throw new UnverifiedTask()
  const batches:Receipt[]=[],used=new Set<string>()
  for(const batch of saved.batches) {
    const available=new Set(flowStatus(plan,batches).tools)
    if(!Array.isArray(batch) || !batch.length || batch.length>available.size) throw new UnverifiedTask()
    const receipts:Receipt=[]
    for(const item of batch) {
      if(!fields(item,['id','name','data']) || typeof item.id!=='string' || !/^[\w-]{1,128}$/u.test(item.id) ||
         used.has(item.id)) throw new UnverifiedTask()
      const {id,name,data}=item
      if(name!=='read_first' && name!=='read_second' && name!=='compare_metrics' || !available.delete(name))
        throw new UnverifiedTask()
      used.add(id)
      let checked:Metrics|undefined
      if(name==='compare_metrics') {
        const a=values(batches,'read_first'),b=values(batches,'read_second')
        if(a && b) checked=differences(a,b)
      } else {
        const {labels}=plan.sources[sourceIndex(name)]
        if(fields(data,labels)) checked=readMetrics(data,{columns:labels.map(label=>({field:label,label}))})
      }
      if(!checked || !fields(data,Object.keys(checked)) || !Object.keys(checked).every(k=>checked[k]===data[k]))
        throw new UnverifiedTask()
      receipts.push({id,name,data:checked})
    }
    batches.push(receipts)
  }
  return batches
}

function trace(batches:Receipt[]) {
  const messages:ToolMessage[]=[]
  for(const batch of batches) {
    messages.push({role:'assistant',content:null,tool_calls:batch.map(({id,name})=>
      ({id,type:'function',function:{name,arguments:'{}'}}))})
    for(const {id,data} of batch) messages.push({role:'tool',tool_call_id:id,content:JSON.stringify(data)})
  }
  return messages
}

export async function chooseNext(options:TeamModelOptions,plan:PairPlan,batches:Receipt[],
  authorize:()=>Promise<void>):Promise<TeamResult<FlowDecision>> {
  const {key,request,signal,requestTimeoutMs,maxTokens}=options
  const {tools,answer}=flowStatus(plan,batches)
  if(answer) throw new UnverifiedTask()
  const catalog=plan.sources.map(({title,labels},i)=>({tool:readers[i],title,labels}))
  if(blockedChat(JSON.stringify(catalog),key)) throw new UnverifiedTask()
  const definitions=tools.map(name=>({type:'function',function:{name,
    description:name==='compare_metrics'?'按原顺序比较两份回执的各项指标。':'读取'+catalog[sourceIndex(name)].title+'的汇总指标。',
    parameters:{type:'object',properties:{},additionalProperties:false}}}))
  const instruction=tools.length?
    '逐步比较这两个来源。按回执选择当前可用的原生工具，先读完所需的来源，再调 compare_metrics。每个工具只调用一次，参数必须是空对象，不附文字。若无法核对，只输出 JSON {"decision":"clarify"}。':
    '核对两份来源与比较工具的回执。确认完整只输出 JSON {"decision":"finish"}，无法核对只输出 JSON {"decision":"clarify"}。'
  await authorize()
  const result=await modelStep(key,[{role:'system',content:instruction},
    {role:'user',content:JSON.stringify({catalog,仅首份有数据才查第二份:plan.conditional})}],
    trace(batches),definitions,signal,request,!tools.length,Math.min(512,maxTokens),requestTimeoutMs,false,{temperature:0})
  const usage=usageOf(result)
  if(!result.msg) return {...usage,failure:result.failure??'unconfirmed'}
  const {msg}=result
  if(result.reason==='stop' && msg.tool_calls==null && typeof msg.content==='string' && msg.content.length<256) {
    try {
      const item=connectorJson(msg.content)
      if(fields(item,['decision'])) {
        if(item.decision==='clarify') return {...usage,value:{answer:connectorQuestions.scope}}
        if(!tools.length && item.decision==='finish') return {...usage,value:{answer:render(plan,batches)}}
      }
    } catch { /* 无法解析的正文不展示。 */ }
    return {...usage,failure:'invalid_output'}
  }
  const proposed=proposedCalls(msg,key)
  if(result.reason!=='tool_calls' || !proposed || proposed.length>tools.length || msg.content!=null && msg.content!=='')
    return {...usage,failure:'forbidden',diagnostic:'malformed_call'}
  const ids=new Set(batches.flat().map(c=>c.id)),remaining=new Set(tools)
  const accepted:Pick<RecordOfCall,'name'|'id'>[]=[]
  for(const {name,id,args} of proposed) {
    if(!fields(args,[]) || (name!=='read_first' && name!=='read_second' && name!=='compare_metrics') ||
       !remaining.delete(name) || ids.has(id) || blockedChat(id,key))
      return {...usage,failure:'forbidden',diagnostic:'wrong_tool'}
    ids.add(id)
    accepted.push({name,id})
  }
  // 整批校验通过后顺序读取，独立的上游请求也不突破单并发策略。
  const batch:Receipt=[]
  try {
    for(const {name,id} of accepted) {
      if(name==='compare_metrics') {
        const a=values(batches,'read_first'),b=values(batches,'read_second')
        if(!a || !b) throw new UnverifiedTask()
        const data=differences(a,b)
        if(!data) throw new UnverifiedTask()
        batch.push({id,name,data})
      } else {
        const source=plan.sources[sourceIndex(name)]
        batch.push({id,name,data:await source.read(authorize)})
      }
    }
    restoreFlow(plan,flowCheckpoint(plan,[...batches,batch]),batches.length+2,key)
    return {...usage,value:{batch}}
  } catch {return {...usage,failure:signal.aborted?'cancelled':'unavailable'}}
}
