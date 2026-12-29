import type { PoolClient } from 'pg'
import { UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep,recordDeliveryIssue } from './agent-settings-runtime.ts'
import { digest } from './memory-store.ts'
import { taskEvent } from './task-planner.ts'
import { writeBrief } from './team-brief.ts'
import type { BriefConstraints, ConstraintIndex } from './team-constraints.ts'
import { draftBranch, planWriting, type BranchReply } from './team-coordinator.ts'
import { assignmentSteps,editor,nextWave,planner,replay,requiredSteps,restoreFlow,reviewer,writer,
  type Entry, type Flow } from './team-flow.ts'
import { planEvent,type WorkGraph } from './team-graph.ts'
import { finalizeBrief } from './team-numbers.ts'
import { checkBrief,validBrief,type QualityDecision,type ReplanDecision } from './team-quality.ts'
import { teamRuntime,type TeamContext } from './team-runtime.ts'

/** 外层历史只保存经过校验的编号和诊断。每份成稿必须从独立密文取回，不能用模型重跑来填补空缺。 */
export async function writeWorkflow(context:TeamContext,question:string,constraints:BriefConstraints,index:ConstraintIndex,
  initial:WorkGraph|'dynamic',assigned?:string[]) {
  const {turn,key}=context
  const {policy,lease,eventKey}=turn
  if(!policy || !lease) throw new UnverifiedTask()
  const {restore,batch,decline,position}=teamRuntime(context,index)
  const dynamic=initial==='dynamic'
  const count=index.clauses.length
  const saved=lease.checkpoint
  const initialStep=position().step
  const limits=()=>({...policy,maxSteps:policy.maxSteps-position().extra})
  if(dynamic && policy.maxSteps<5)
    return decline('当前执行上限不足以完成规划、分工和最终校验。请缩小范围或联系管理员。')
  const entries:unknown[]=[]
  const checkpoint=()=>({checkpoint:{flow:1,index,entries}})
  if(initialStep!==1) {
    if(!restoreFlow(saved,index,initial,initialStep,limits()) ||
      !saved || typeof saved!=='object' || !('entries' in saved) || !Array.isArray(saved.entries)) throw new UnverifiedTask()
    entries.push(...saved.entries)
  } else if(dynamic) {
    await batch<WorkGraph>([],[{template:planner,operation:10,run:o=>planWriting(o,constraints.clauses,Math.min(5,count,limits().maxSteps-3))}],
      async([plan],db,steps)=>{
        entries.push({plan})
        await recordAgentStep(db,eventKey,steps[0],'auto_team')
        return {...checkpoint(),events:plan.groups.map((_,i)=>planEvent(plan,constraints.clauses,i+1))}
      },4)
  }

  // 已交付的不同版本即使原题相似也不能互用。依赖步骤变更后，旧下游的摘要无法匹配。
  const source=digest(question,turn.project?.draft??'',JSON.stringify(turn.styles??[]))
  function branch(flow:Flow,id:number) {
    return digest(source,String(id),JSON.stringify(flow.graph.groups[id-1]),
      JSON.stringify(flow.graph.after[id-1].map(from=>[from,flow.receipts[from-1]])))
  }
  async function load(flow:Flow,id:number) {
    const value=await restore(flow.receipts[id-1],writer,branch(flow,id))
    if(!validBrief(value,key,1800)) throw new UnverifiedTask()
    return value
  }
  while(lease.step<=policy.maxSteps) {
    const flow=replay(initial,entries,count,limits())
    if(!flow || flow.previous.length+1!==position().step) throw new UnverifiedTask()
    const {previous,graph,receipts}=flow
    const wave=nextWave(flow)
    const step=lease.step
    const spare=()=>limits().maxSteps-requiredSteps(flow)
    if(position().pending) {
      for(const [i,receipt] of receipts.entries()) if(receipt) await load(flow,i+1)
    }
    const replan=flow.replans<policy.maxReplans
    if(wave.length) {
      const jobs=await Promise.all(wave.map(async(id)=>{
        const own=assigned?.[id-1]??graph.groups[id-1].map(n=>constraints.clauses[n-1]).join('\n')
        const inputs=await Promise.all(graph.after[id-1].map(async from=>({id:from,draft:await load(flow,from)})))
        const config=()=>({id,count:graph.groups.length,inputs,dynamic,
          canDefer:dynamic && !flow.retry && spare()>0 && replan && inputs.length<graph.groups.length-1,
          fix:flow.retry===id,redo:flow.revised.includes(id)})
        return {template:writer,operation:assignmentSteps[id-1],branch:branch(flow,id),
          run:(options:Parameters<typeof draftBranch>[0])=>draftBranch(options,own,config())}
      }))
      const commit=async(values:BranchReply[],db:PoolClient,steps:number[],offset=-1)=>{
        const needs=values.map(value=>typeof value==='string'?0:value.needs)
        if(offset>=0) needs.splice(offset,0,0)
        const entry:Entry={needs,invalid:wave[offset]??0}
        const next=replay(initial,[...entries,entry],count,limits())
        if(!next) {
          if(offset>=0) return
          throw new UnverifiedTask()
        }
        entries.push(entry)
        const events=[]
        for(const [i,need] of needs.entries()) {
          if(!need && i!==offset) continue
          await recordAgentStep(db,eventKey,steps[i],need?'replan':'correction')
          events.push(taskEvent(need?100:110))
          if(need) events.push(planEvent(next.graph,constraints.clauses,wave[i]))
        }
        return {...checkpoint(),events}
      }
      await batch<BranchReply>(previous,jobs,async(values,db,steps)=>{
        const decision=await commit(values,db,steps)
        if(!decision) throw new UnverifiedTask()
        return decision
      },requiredSteps(flow)-previous.length-jobs.length,spare()>0 && flow.corrections<policy.maxCorrections?
        (offset,db,values)=>commit(values,db,wave.map((_,i)=>step+i),offset):undefined,
        (done,failed)=>{
          // 同波的成功回执也可能提出新增依赖，要在付费补做前给这些分支保留足够步数。
          const needs=wave.map((_,i)=>{
            const reply=done.get(i)
            return typeof reply==='object'?reply.needs:0
          })
          return !!replay(initial,[...entries,{needs,invalid:0}],count,{...policy,maxSteps:limits().maxSteps-failed})
        })
      continue
    }

    const merged=digest(source,JSON.stringify(receipts),flow.feedback)
    if(!flow.draft) {
      const parts=await Promise.all(receipts.map((_,i)=>load(flow,i+1)))
      await batch<string>(previous,[{template:editor,operation:360,branch:merged,
        run:o=>writeBrief(o,editor,question,{parts},flow.feedback)}],async()=>{
        entries.push({edited:true})
        return checkpoint()
      },1)
      continue
    }

    const draft=await restore(flow.draft,editor,merged)
    if(!validBrief(draft,key,12000)) throw new UnverifiedTask()
    const answer=await batch<QualityDecision|ReplanDecision>(previous,[{template:reviewer,operation:260,
      run:o=>checkBrief(o,question,constraints,draft,dynamic && replan && spare()>=3)}],async([result],db,[reviewStep])=>{
      const outcome=result.action==='replan'?undefined:result.action==='clarify'?
        {reason:'clarify' as const,answer:result.answer}:finalizeBrief(question,constraints,result.answer)
      if(result.action==='replan' || outcome?.reason && outcome.reason!=='clarify') {
        const entry:Entry=result.action==='replan'?{redo:result.redo,issue:'branch'}:
          {redo:[],issue:outcome?.reason??'other'}
        if(replay(initial,[...entries,entry],count,limits())) {
          entries.push(entry)
          await recordAgentStep(db,eventKey,reviewStep,'replan')
          return {...checkpoint(),events:[taskEvent(100)]}
        }
      }
      if(!outcome || outcome.reason) {
        await recordDeliveryIssue(db,eventKey,reviewStep,outcome?.reason??'other')
        return {answer:outcome?.answer??'已隐藏未通过复核的草稿。剩余执行步骤不足以重做关联分工，请缩小任务范围。',
          events:[taskEvent(290)]}
      }
      const changed=result.action==='repair' || flow.replans>0 || flow.corrections>0
      await recordAgentStep(db,eventKey,reviewStep,changed?'quality_repair':'quality_pass')
      return {answer:outcome.answer,events:[taskEvent(changed?280:270)]}
    },0)
    if(answer) return answer
  }
  throw new UnverifiedTask()
}
