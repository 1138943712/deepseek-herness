import { fields, positive } from '../../packages/contracts/memory.ts'
import { ChatStatus } from '../../packages/contracts/chat-codes.ts'

/** 只进入主任务的加密断点。start 为首批实际步号，failed 为从零开始的批内位置。
 * 无该字段的旧任务不能获得额外模型调用。每批最多补做一次，不覆盖原计量。 */
export interface Attempt {
  start:number
  templates:number[]
  failed:number[]
  signature:string
  until:number
}
export type PriorStep=number|{invalid:number}

export function isAttempts(value:unknown):value is Attempt[] {
  if(!Array.isArray(value) || value.length>6) return false
  let first=1
  for(const item of value) {
    if(!fields(item,['start','templates','failed','signature','until']) ||
      !positive(item.start) || item.start<first || typeof item.until!=='number' || !Number.isSafeInteger(item.until) || item.until<1 ||
      typeof item.signature!=='string' || !/^[a-f0-9]{64}$/u.test(item.signature) ||
      !Array.isArray(item.templates) || !item.templates.length || item.templates.length>5 ||
      !item.templates.every(t=>positive(t) && (t>=21 && t<=30 || t===34)) ||
      !Array.isArray(item.failed) || !item.failed.length) return false
    let last=-1
    for(const offset of item.failed) {
      if(!Number.isSafeInteger(offset) || offset<=last || offset>=item.templates.length) return false
      last=offset
    }
    first=item.start+item.templates.length+item.failed.length
    if(first>13) return false
  }
  return true
}

interface Position {step:number;attempts?:Attempt[]}

/** 流程按原顺序组稿，账本按实际发送顺序计量。只用断点中经认证的临时拒绝重建对应关系。 */
export function positions(lease:Position) {
  const actual:number[]=[]
  const rejected=new Map<number,number>()
  let pending:Attempt|undefined
  let cursor=1
  for(const batch of lease.attempts??[]) {
    const next=batch.start+batch.templates.length
    if(next>lease.step || pending || batch.start<cursor) return
    while(cursor<batch.start) actual.push(cursor++)
    for(const i of batch.failed) rejected.set(batch.start+i,batch.templates[i])
    if(next===lease.step) {
      pending=batch
      cursor=next
      break
    }
    cursor=next+batch.failed.length
    if(cursor>lease.step) return
    for(const [i] of batch.templates.entries()) {
      const retry=batch.failed.indexOf(i)
      actual.push(retry<0?batch.start+i:next+retry)
    }
  }
  while(cursor<lease.step) actual.push(cursor++)
  const step=actual.length+1
  function number(logical:number) {
    if(logical<step) return actual[logical-1]
    if(!pending) return lease.step+logical-step
    const offset=logical-step
    const retry=pending.failed.indexOf(offset)
    return retry<0?pending.start+offset:lease.step+retry
  }
  return {step,number,pending,extra:rejected.size,rejected}
}

interface UsageRow {step_no:number;status_code:number;template_version:number;model_id:string;refused:boolean}
export function matchesUsage(layout:NonNullable<ReturnType<typeof positions>>,previous:readonly PriorStep[],
  rows:UsageRow[],model:string) {
  if(previous.length+1!==layout.step) return false
  function matches(step:number,expected:PriorStep) {
    const row=rows[step-1]
    return row?.step_no===step && row.model_id===model &&
      row.template_version===(typeof expected==='number'?expected:expected.invalid) &&
      row.status_code===(typeof expected==='number'?ChatStatus.Completed:ChatStatus.Unconfirmed)
  }
  for(const [step,template] of layout.rejected)
    if(!matches(step,{invalid:template}) || !rows[step-1].refused) return false
  if(layout.pending) {
    const {start,templates,failed}=layout.pending
    for(const [i,template] of templates.entries())
      if(!failed.includes(i) && !matches(start+i,template)) return false
  }
  return previous.every((item,i)=>matches(layout.number(i+1),item))
}
