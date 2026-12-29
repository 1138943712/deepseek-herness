import { factFeedback } from './branch-repair.ts'
import { isDeepStrictEqual } from 'node:util'
import { fields,positive } from '../../packages/contracts/memory.ts'
import type { AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { affected, connect, needsPlanning, ready, validGraph, type WorkGraph } from './team-graph.ts'
import type { ConstraintIndex } from './team-constraints.ts'
import type { PriorStep } from './team-runtime.ts'

export const planner=34,writer=26,editor=28,reviewer=30
export const assignmentSteps=[310,320,330,340,350] as const
export type Limits=Pick<AgentPolicy,'maxSteps'|'maxReplans'|'maxCorrections'>
export type Entry={plan:WorkGraph;measure?:number;people?:true}|{queried:number}|{changed:number}|{needs:number[];invalid:number}|{edited:true}|{invalidReview:true}|{reviewIssue:string}|{redo:number[];issue:string}
export interface Flow {
  graph:WorkGraph
  receipts:number[]
  revised:number[]
  draft:number
  feedback:string
  previous:PriorStep[]
  retry:number
  reviewRetry?:true
  reviewIssue?:string
  corrections:number
  replans:number
  measure?:{clause:number;group:number;step:number}
  changed?:number
}
export const feedback={
  ...factFeedback,
  name:'核实并逐字保留指定名称，避免扩写。',
  budget:'重新核对各笔金额及合计和预算上限。',
  length:'请重新核对篇幅，按原话字数要求撰写。',
  schedule:'重新核对座位、人数、起止时刻与换场安排。',
  structure:'请遵守导语和核算段的分工，不要添加数字或重复事实段。',
  other:'重新检查原话规定的硬条件、执行顺序、资源限制和格式。',
  branch:'请综合已按复核意见重写的分工稿，逐条检查原文要求。',
}

export function startingPlan(question:string,index:ConstraintIndex,assigned?:string[]) {
  if(assigned) return {groups:assigned.map((_,i)=>[i+1]),after:assigned.map(()=>[])}
  if(needsPlanning(question,index.clauses.length)) return 'dynamic'
}

/** 外层断点只保留编号和受限原因码。逐波重建每份材料的步骤号及模板，不能从恢复点指定可用工作或消耗次数。 */
export function replay(initial:WorkGraph|'dynamic',entries:readonly unknown[],count:number,limits:Limits):Flow|undefined {
  if(!entries.length && initial==='dynamic' || entries.length>limits.maxSteps) return
  const first=entries[0]
  const planning=fields(first,['plan']) || (fields(first,['plan','measure']) ||
    fields(first,['plan','measure','people']) && first.people===true) && positive(first.measure)
  const measure=initial==='dynamic' && planning && 'measure' in first && positive(first.measure)?first.measure:0
  const graph=initial==='dynamic'?planning && validGraph(first.plan,count,limits.maxSteps-(measure?4:3))?first.plan:undefined:initial
  if(!graph) return
  const dynamic=initial==='dynamic'
  const flow:Flow={graph,receipts:graph.groups.map(()=>0),revised:[],draft:0,feedback:'',previous:dynamic?[planner]:[],
    retry:0,corrections:0,replans:0}
  if(measure) {
    const group=graph.groups.findIndex(ids=>ids.includes(measure))+1
    if(!group) return
    flow.measure={clause:measure,group,step:0}
  }
  for(const entry of entries.slice(dynamic?1:0)) {
    // 本人的一次人数修订只使相关分支及下游失效。旧请求和旧核算仍计入步数。
    if(fields(entry,['changed'])) {
      if(!dynamic || !flow.measure || flow.changed || flow.draft || flow.retry || !positive(entry.changed) || entry.changed>count) return
      flow.changed=entry.changed
      flow.measure.step=0
      flow.revised=affected(flow.graph,[...new Set([entry.changed,flow.measure.clause])])
      for(const id of flow.revised) flow.receipts[id-1]=0
      continue
    }
    if(flow.measure && !flow.measure.step) {
      if(!fields(entry,['queried']) || entry.queried!==flow.measure.group) return
      flow.measure.step=flow.previous.push(writer)
      continue
    }
    const wave=nextWave(flow)
    if(wave.length) {
      if(!fields(entry,['needs','invalid']) || !Array.isArray(entry.needs) || entry.needs.length!==wave.length ||
        typeof entry.invalid!=='number' || !Number.isSafeInteger(entry.invalid) ||
        entry.invalid!==0 && !wave.includes(entry.invalid)) return
      flow.retry=entry.invalid
      if(flow.retry && ++flow.corrections>limits.maxCorrections) return
      for(const [i,id] of wave.entries()) {
        const need=entry.needs[i]
        const invalid=flow.retry===id
        flow.previous.push(invalid?{invalid:writer}:writer)
        if(need===0) {
          if(!invalid) flow.receipts[id-1]=flow.previous.length
          continue
        }
        if(!dynamic || invalid || ++flow.replans>limits.maxReplans) return
        const amended=connect(flow.graph,id,need)
        if(!amended) return
        flow.graph=amended
      }
    } else if(!flow.draft) {
      if(!fields(entry,['edited']) || entry.edited!==true || !flow.receipts.every(Boolean)) return
      flow.previous.push(editor)
      flow.draft=flow.previous.length
    } else if(fields(entry,['reviewIssue'])) {
      // 有效终审回执与核算冲突，最后一步只重审原合稿。保留已计量的成功回执及合稿摘要。
      if(typeof entry.reviewIssue!=='string' || !Object.hasOwn(factFeedback,entry.reviewIssue) ||
        !flow.measure || flow.reviewRetry || flow.previous.length+2!==limits.maxSteps ||
        flow.replans>=limits.maxReplans || ++flow.corrections>limits.maxCorrections) return
      flow.reviewRetry=true
      flow.reviewIssue=entry.reviewIssue
      flow.previous.push(reviewer)
    } else if(fields(entry,['invalidReview'])) {
      if(entry.invalidReview!==true || !flow.measure || flow.reviewRetry || ++flow.corrections>limits.maxCorrections) return
      flow.reviewRetry=true
      flow.previous.push({invalid:reviewer})
    } else {
      if(!fields(entry,['redo','issue']) || !Array.isArray(entry.redo) || typeof entry.issue!=='string' ||
        !Object.hasOwn(feedback,entry.issue) || ++flow.replans>limits.maxReplans) return
      const reset=affected(flow.graph,entry.redo)
      if(Object.hasOwn(factFeedback,entry.issue)) {
        if(!flow.measure || entry.redo.length && !reset.length) return
      } else if(entry.issue==='branch' ? !dynamic || !reset.length : entry.redo.length) return
      flow.feedback=entry.issue
      flow.revised=reset
      for(const id of reset) flow.receipts[id-1]=0
      flow.previous.push(reviewer)
      flow.draft=0
    }
    if(flow.previous.length>=limits.maxSteps) return
  }
  if(requiredSteps(flow)>limits.maxSteps) return
  return flow
}

export function nextWave(flow:Flow) {
  return flow.retry?[flow.retry]:ready(flow.graph,flow.receipts)
}
export function requiredSteps(flow:Flow) {
  return flow.previous.length+flow.receipts.filter(step=>!step).length+(flow.draft?1:2)+(flow.measure?.step===0?1:0)
}

export function restoreFlow(saved:unknown,index:ConstraintIndex,initial:WorkGraph|'dynamic',step:number,limits:Limits) {
  if(!fields(saved,['flow','index','entries']) || saved.flow!==1 || !isDeepStrictEqual(saved.index,index) ||
    !Array.isArray(saved.entries)) return
  const flow=replay(initial,saved.entries,index.clauses.length,limits)
  if(!flow || flow.previous.length+1!==step) return
  return flow
}
