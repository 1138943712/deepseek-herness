import { isDeepStrictEqual } from 'node:util'
import { fields } from '../../packages/contracts/memory.ts'
import type { AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import type { TaskCall,TaskInput } from '../../packages/contracts/task-tools.ts'
import type { BranchInput } from './branch-input.ts'
import { amount,calculate,decimal,scale } from './task-data-decimal.ts'
import { computeTool,permitsTool } from './tool-center.ts'
import { checkedCalls,type ToolMessage } from './read-tools.ts'
import { taskRegistry } from './task-tools.ts'
import { blockedChat } from './deepseek-chat.ts'

const tools=['calculate','aggregate_data','compare_data'] as const
type Measure=typeof tools[number]
export const measureEvent={calculate:30,aggregate_data:40,compare_data:50} as const
export function measures(input:BranchInput,policy:AgentPolicy) {
  return tools.filter(name=>(input.kind==='expense' || name==='calculate') && permitsTool(policy,name))
}

/** 用本轮原文独立计算核对值。保留原始单价、份数、单位和带符号的差额，超预算不得取绝对值冒充结余。 */
function expenseProof(input:Extract<BranchInput,{kind:'expense'}>) {
  const items=input.items.map(({label,price,perPerson})=>{
    const count=perPerson?input.people:1
    return {label,price,count,subtotal:decimal(amount(price)*BigInt(count))}
  })
  const sum=items.reduce((value,item)=>value+amount(item.subtotal),0n)
  const balance=amount(input.budget)-sum
  const adjustable=items.filter((_,i)=>input.items[i].perPerson)
  // 只有一笔可调的人均费用时才可给出精确上限。下取整到分，避免小数进位后超支。
  const limit=amount(input.budget)-sum+(adjustable[0]?amount(adjustable[0].subtotal):0n)
  const maxPrice=balance<0n && input.people>0 && adjustable.length===1 && limit>=0n?
    decimal(limit/BigInt(input.people)/(scale/100n)*(scale/100n)):undefined
  return {kind:'expense' as const,items,budget:input.budget,total:decimal(sum),balance:decimal(balance),
    people:input.people,unit:'元',table:input.table,...maxPrice?{adjustment:{label:adjustable[0].label,maxPrice}}:{}}
}

export type Proof=ReturnType<typeof expenseProof>|{kind:'expression';expression:string;value:string;rounded:boolean}
export interface BranchReceipt {calls:{id:string;name:Measure}[];evidence:Proof}
function facts(input:BranchInput):Proof {
  return input.kind==='expense'?expenseProof(input):
    {kind:'expression',expression:input.expression,...calculate(input.expression)}
}

/** 三个工具在同一组已确认输入上核算不同内容。独立核对服务返回字段，拒绝金额、单位或结构错误。 */
function query(name:Measure,proof:Proof):{source:TaskInput;expected:object} {
  if(proof.kind==='expression')
    return {source:{rows:[],expression:proof.expression},expected:{value:proof.value,rounded:proof.rounded}}
  const {items,total,budget,balance,unit}=proof
  if(name==='calculate') return {
    source:{rows:[],expression:items.map(item=>item.count+'*'+item.price).join('+')},expected:{value:total,rounded:false}}
  if(name==='aggregate_data') {
    const rows=items.map(({label,subtotal})=>({label,quantity:subtotal,unit}))
    return {source:{rows},expected:{count:rows.length,totals:[{unit,count:rows.length,quantity:total}]}}
  }
  const label='费用'
  return {
    source:{rows:[{label,quantity:total,unit}],compare:[{label,quantity:budget,unit}]},
    expected:{changes:[{label,unit,before:total,after:budget,delta:balance}]},
  }
}

function allowed(calls:unknown,policy:AgentPolicy,input:BranchInput,key:string) {
  const names=measures(input,policy)
  const parsed=checkedCalls(taskRegistry(names),calls,new Set())
  if(!parsed || parsed.some(call=>blockedChat(call.id,key))) return
  const verified:BranchReceipt['calls']=[]
  for(const {id,name} of parsed) {
    const target=names.find(value=>value===name)
    if(!target) return
    verified.push({id,name:target})
  }
  return verified
}

export function verifyReceipt(value:unknown,policy:AgentPolicy,input:BranchInput,key:string):BranchReceipt|undefined {
  if(!fields(value,['calls','evidence'])) return
  const calls=allowed(value.calls,policy,input,key)
  if(!calls) return
  const evidence=facts(input)
  if(isDeepStrictEqual(evidence,value.evidence)) return {calls,evidence}
}

/** 只读工具仅执行一次。恢复时读取已加密、绑定该分支的结果并独立比对，不再分派工具。 */
export function runMeasures(calls:TaskCall[],policy:AgentPolicy,input:BranchInput,key:string):BranchReceipt|undefined {
  const verified=allowed(calls,policy,input,key)
  if(!verified) return
  const evidence=facts(input)
  for(const {name} of verified) {
    const {source,expected}=query(name,evidence)
    if(!isDeepStrictEqual(computeTool(policy,name,source,''),expected)) return
  }
  return {calls:verified,evidence}
}

/** 不带回模型附言、思考或自报参数。原生工具回复与本次调用标识一一对应。 */
export function proofTrace({calls,evidence}:BranchReceipt):ToolMessage[] {
  return [{role:'assistant',content:null,tool_calls:calls.map(({name,id})=>
    ({type:'function',id,function:{name,arguments:'{}'}}))},
    ...calls.map(({id,name})=>({role:'tool' as const,tool_call_id:id,content:JSON.stringify(query(name,evidence).expected)}))]
}

export function proofText(data:Proof) {
  if(data.kind==='expression') return '核算结果为 '+data.expression+(data.rounded?' ≈ ':' = ')+data.value+'。'
  const {items,people,total,budget,balance,adjustment,table}=data
  const detail=table?['| 项目 | 数量 | 单价（元） | 小计（元） |','| --- | ---: | ---: | ---: |',
    ...items.map(({label,count,price,subtotal})=>'| '+[label,count,price,subtotal].join(' | ')+' |')].join('\n'):
    items.map(({label,count,price,subtotal})=>label+' '+(count>1?price+' 元 × '+count+' 人 = ':'')+subtotal+' 元').join('、')+'。'
  return [detail,(people?'按 '+people+' 人核算，':'')+'合计 '+total+' 元，预算 '+budget+' 元，'+
    (balance.startsWith('-')?'超支 '+balance.slice(1)+' 元，当前方案超出预算。':'结余 '+balance+' 元。'),
    adjustment?'其他费用不变时，每人'+adjustment.label+'最多 '+adjustment.maxPrice+' 元。':''].filter(Boolean).join('\n')
}
