import type { PoolClient } from 'pg'
import { UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep,recordDeliveryIssue } from './agent-settings-runtime.ts'
import { digest } from './memory-store.ts'
import { taskEvent } from './task-planner.ts'
import { writeBrief } from './team-brief.ts'
import { briefConstraints,type BriefConstraints,type ConstraintIndex } from './team-constraints.ts'
import { draftBranch, planWriting, type BranchReply } from './team-coordinator.ts'
import { assignmentSteps,editor,nextWave,planner,replay,requiredSteps,restoreFlow,reviewer,writer,
  type Entry, type Flow } from './team-flow.ts'
import { affected,planEvent,type WorkGraph } from './team-graph.ts'
import { branchInput } from './branch-input.ts'
import { factRepair,withoutLedger } from './branch-repair.ts'
import { deliverChecked } from './branch-delivery.ts'
import { chooseMeasure } from './branch-choice.ts'
import { measureEvent,measures,verifyReceipt,type BranchReceipt } from './branch-proof.ts'
import { reviseBrief } from './project-edit.ts'
import { structuredPlan } from './team-structured.ts'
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
  lease.supportsAmendment=dynamic
  const count=index.clauses.length
  const saved=lease.checkpoint
  const initialStep=position().step
  const limits=()=>({...policy,maxSteps:policy.maxSteps-position().extra})
  // 旧分工计划没有 measure 字段，恢复时不能因新规则而多一次模型调用。
  const offered=dynamic && !structuredPlan(question)?branchInput(question):undefined
  const reserved=offered?1:0
  if(initialStep===1 && dynamic && policy.maxSteps<5+reserved)
    return decline('当前执行上限不足以完成规划、分工和最终校验。请缩小范围或联系管理员。')
  if(initialStep===1 && offered && !measures(offered,policy).length)
    return decline('本次核算所需的本地只读工具均未开放，无法核对数值。本轮没有外发。','forbidden')
  const entries:unknown[]=[]
  const checkpoint=()=>({checkpoint:{flow:1,index,entries}})
  if(initialStep!==1) {
    if(!restoreFlow(saved,index,initial,initialStep,limits()) ||
      !saved || typeof saved!=='object' || !('entries' in saved) || !Array.isArray(saved.entries)) throw new UnverifiedTask()
    entries.push(...saved.entries)
  } else if(dynamic) {
    await batch<WorkGraph>([],[{template:planner,operation:10,run:o=>planWriting(o,constraints.clauses,Math.min(5,count,limits().maxSteps-3-reserved),offered?.clause)}],
      async([plan],db,steps)=>{
        const probe=offered?.kind==='expense' && offered.people>0 &&
          reviseBrief(question,{kind:'change',changes:[{slot:'人数',amount:offered.people===1?'2':'1',unit:'人'}]})
        const clauses=probe?briefConstraints(probe).clauses:[]
        const changed=clauses.flatMap((part,i)=>part!==constraints.clauses[i]?[i+1]:[])
        const editable=clauses.length===count && changed.length===1
        if(editable) lease.peopleClause=changed[0]
        entries.push({plan,...offered?{measure:offered.clause}:{},...editable?{people:true}:{}})
        await recordAgentStep(db,eventKey,steps[0],'auto_team')
        return {...checkpoint(),events:plan.groups.map((_,i)=>planEvent(plan,constraints.clauses,i+1))}
      },4+reserved)
  }

  // 已交付的不同版本即使原题相似也不能互用。依赖步骤变更后，旧下游的摘要无法匹配。
  const source=digest(question,turn.project?.draft??'',JSON.stringify(turn.styles??[]))
  const changed=/^人数改[成为]([1-9]\d{0,4})人(?:[，,]预算不变)?$/u.exec(lease.amendment??'')
  if(changed) {
    const next=reviseBrief(question,{kind:'change',changes:[{slot:'人数',amount:changed[1],unit:'人'}]})
    const incoming=next && branchInput(next)
    if(!next || !incoming || incoming.kind!=='expense' || offered?.kind!=='expense' ||
      incoming.people!==Number(changed[1]) || !offered.people || offered.clause!==incoming.clause)
      return decline('人数修改需要带唯一人数的可核算预算方案，请明确人数、费用和总预算。','missing_context')
    const revised=briefConstraints(next)
    const changes=revised.clauses.flatMap((part,i)=>part===constraints.clauses[i]?[]:[i+1])
    if(revised.clauses.length!==count || changes.length>1) throw new UnverifiedTask()
    if(changes.length) {
      const flow=replay(initial,entries,count,limits())
      if(!flow?.measure || flow.changed && flow.changed!==changes[0]) throw new UnverifiedTask()
      if(!flow.changed) {
        entries.push({changed:changes[0]})
        if(!replay(initial,entries,count,limits()))
          return decline('剩余步骤不足以重新核算并完成关联分工，请用调整后的人数另开任务。')
      }
      constraints=revised
      question=next
    }
  }
  const input=changed?branchInput(question):offered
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
    const {previous,graph,receipts,measure}=flow
    if(flow.changed && !changed) throw new UnverifiedTask()
    let receipt:BranchReceipt|undefined
    if(measure) {
      if(!input || input.clause!==measure.clause || !measures(input,policy).length) throw new UnverifiedTask()
      const hash=digest(source,'measure-v1',String(measure.group),JSON.stringify(input))
      if(!measure.step) {
        await batch<BranchReceipt>(previous,[{template:writer,operation:20,branch:hash,
          run:o=>chooseMeasure(o,policy,measure.group,input)}],async([result],db,[number])=>{
          const verified=verifyReceipt(result,policy,input,key)
          if(!verified) throw new UnverifiedTask()
          const events=[]
          for(const call of verified.calls) {
            await recordAgentStep(db,eventKey,number,'tool',undefined,call.name)
            events.push(taskEvent(measureEvent[call.name]))
          }
          // 重新核算后只清除受影响分工的完成标记，未变的独立稿仍显示为已完成。
          if(flow.changed) events.push(...flow.revised.map(id=>planEvent(graph,constraints.clauses,id)))
          entries.push({queried:measure.group})
          return {...checkpoint(),events}
        },requiredSteps(flow)-previous.length-1)
        continue
      }
      receipt=verifyReceipt(await restore(measure.step,writer,hash),policy,input,key)
      if(!receipt) throw new UnverifiedTask()
    }
    const related=measure?affected(graph,[measure.clause]):[]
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
          ...receipt && related.includes(id)?{evidence:receipt.evidence}:{},
          ...measure?.group===id?{receipt}:{},
          canDefer:dynamic && !flow.retry && spare()>0 && replan && inputs.length<graph.groups.length-1,
          fix:flow.retry===id,redo:flow.revised.includes(id),issue:flow.feedback})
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

    const extra={evidence:receipt?.evidence,amendment:lease.amendment}
    const merged=digest(source,JSON.stringify(receipts),flow.feedback)
    if(!flow.draft) {
      const parts=await Promise.all(receipts.map((_,i)=>load(flow,i+1)))
      await batch<string>(previous,[{template:editor,operation:360,branch:merged,
        run:o=>writeBrief(o,editor,question,{parts},flow.feedback,extra)}],async()=>{
        entries.push({edited:true})
        return checkpoint()
      },1)
      continue
    }

    const mergedText=await restore(flow.draft,editor,merged)
    if(!validBrief(mergedText,key,12000)) throw new UnverifiedTask()
    const evidence=receipt?.evidence
    const draft=withoutLedger(mergedText,evidence)
    // 批次登记前读取本人的受控分工稿，不把材料交给无关分支，不在提交事务内再开启读事务。
    const originals=evidence && replan?await Promise.all(receipts.map((_,i)=>load(flow,i+1))):undefined
    const answer=await batch<QualityDecision|ReplanDecision>(previous,[{template:reviewer,operation:260,
      run:o=>checkBrief(o,question,constraints,draft,dynamic && replan && spare()>=3,extra,flow.reviewRetry,flow.reviewIssue)}],async([result],db,[reviewStep])=>{
      const candidate=result.action==='replan'?draft:withoutLedger(result.answer,evidence)
      const outcome=result.action==='replan'?undefined:result.action==='clarify'?
        {reason:'clarify' as const,answer:result.answer}:deliverChecked(question,constraints,candidate,evidence)
      if(result.action==='replan' || outcome?.reason && outcome.reason!=='clarify') {
        const local=originals && evidence?factRepair(evidence,candidate,graph,originals):undefined
        const entry:Entry=local??(result.action==='replan'?{redo:result.redo,issue:'branch'}:
          {redo:[],issue:outcome?.reason??'other'})
        const next=replay(initial,[...entries,entry],count,limits())
        if(next) {
          entries.push(entry)
          await recordAgentStep(db,eventKey,reviewStep,'replan')
          const revised=local?next.revised.map(id=>planEvent(graph,constraints.clauses,id)):[]
          return {...checkpoint(),events:[taskEvent(100),...revised]}
        }
        if(local && !local.redo.length && result.action!=='replan' && spare()===1) {
          const correction:Entry={reviewIssue:local.issue}
          if(replay(initial,[...entries,correction],count,limits())) {
            entries.push(correction)
            await recordAgentStep(db,eventKey,reviewStep,'correction')
            return {...checkpoint(),events:[taskEvent(110)]}
          }
        }
      }
      if(!outcome || outcome.reason) {
        await recordDeliveryIssue(db,eventKey,reviewStep,outcome?.reason??'other')
        return {answer:outcome?.answer??'已隐藏未通过复核的草稿。剩余执行步骤不足以重做关联分工，请缩小任务范围。',
          events:[taskEvent(290)]}
      }
      if(lease.amendment) turn.project={...turn.project,brief:question}
      const changed=result.action==='repair' || draft!==mergedText || flow.replans>0 || flow.corrections>0 || !!flow.changed
      await recordAgentStep(db,eventKey,reviewStep,changed?'quality_repair':'quality_pass')
      return {answer:outcome.answer,events:[taskEvent(changed?280:270)]}
    },0,evidence && !flow.reviewRetry && spare()>0 && flow.corrections<policy.maxCorrections?
      async(_offset,db)=>{
        const rejected:Entry={invalidReview:true}
        if(!replay(initial,[...entries,rejected],count,limits())) return
        entries.push(rejected)
        await recordAgentStep(db,eventKey,step,'correction')
        return {...checkpoint(),events:[taskEvent(110)]}
      }:undefined)
    if(answer) return answer
  }
  throw new UnverifiedTask()
}
