import { isDeepStrictEqual } from 'node:util'
import { fields, record } from '../../packages/contracts/memory.ts'
import { UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep, recordDeliveryIssue } from './agent-settings-runtime.ts'
import { taskEvent } from './task-planner.ts'
import { branchInput } from './branch-input.ts'
import { unparsedTeamList } from './task-context.ts'
import { assessBrief, type Decision } from './team-auto.ts'
import { validParts, writeBrief } from './team-brief.ts'
import { briefConstraints, constraintIndex, type ConstraintIndex } from './team-constraints.ts'
import { startingPlan } from './team-flow.ts'
import { writeWorkflow } from './team-workflow.ts'
import { parallelAssignments } from './team-instruction.ts'
import { finalizeBrief } from './team-numbers.ts'
import { checkBrief, validBrief, type QualityDecision } from './team-quality.ts'
import { declinesBriefTeam } from './team-route.ts'
import { teamRuntime, type TeamContext } from './team-runtime.ts'
import { structuredPlan } from './team-structured.ts'

const plan=26,risk=27,editor=28,assess=29,quality=30
const assignmentSteps=[310,320,330,340,350] as const
const outcomes={
  pass:{event:'quality_pass',operation:270},
  repair:{event:'quality_repair',operation:280},
  clarify:{event:'quality_clarify',operation:290},
} as const

// 仅单类任务可让本地核算替代额外的风险稿与合稿。用户明确要求分别评估时保留原有分工。
function independentCalculation(question:string) {
  const text=question.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
  if(/多智能体|多角色|多方|协作|分工|多(?:个|种)?(?:视角|角度|立场|观点)|分(?:别|头)(?:从|给出|评估|分析|审查)|独立(?:风险)?(?:评估|分析|审查|复核)|交叉(?:复核|评估|验证)|(?:[两二三四2-9]|不同|各)(?:个|种)?(?:视角|角度|立场|角色)|从[^,;。!?]{1,18}[、与和及][^,;。!?]{1,18}(?:视角|角度|立场)/u.test(text)) return false
  const local=structuredPlan(question)
  return local?.kind==='budget' || local?.kind==='schedule' || local?.kind==='conditional'
}

/** 显式分工以本轮清单为准。每波只登记可立即外发的分支，波间先保存完成稿，再次核实原文和授权。 */
async function parallelDraft(context:TeamContext,question:string,index:ConstraintIndex,assignments:string[]) {
  const {lease}=context.turn
  if(!lease) throw new UnverifiedTask()
  const {batch}=teamRuntime(context,index)
  const width=3
  const count=assignments.length
  const previous=assignments.map(()=>plan)
  const saved=lease.checkpoint
  let parts:readonly string[]=[]
  if(lease.step>1) {
    if(!record(saved) || saved.fanOut!==count || !isDeepStrictEqual(saved.index,index)) throw new UnverifiedTask()
    if(lease.step===count+2) {
      if(!fields(saved,['index','fanOut','draft']) || !validBrief(saved.draft,context.key,12000)) throw new UnverifiedTask()
      return {previous:[...previous,editor],draft:saved.draft}
    }
    if(!fields(saved,['index','fanOut','parts']) || !validParts(saved.parts,context.key) ||
      saved.parts.length!==lease.step-1 || saved.parts.length>count ||
      saved.parts.length!==count && saved.parts.length!==width) throw new UnverifiedTask()
    parts=saved.parts
  }
  while(parts.length<count) {
    const jobs=assignments.slice(parts.length,parts.length+width)
    await batch<string>(previous.slice(0,parts.length),jobs.map((item,i)=>({
      template:plan,operation:assignmentSteps[parts.length+i],run:o=>writeBrief(o,plan,item),
    })),async(values)=>{
      parts=[...parts,...values]
      return {checkpoint:{index,fanOut:count,parts}}
    })
  }
  let draft:string|undefined
  await batch<string>(previous,[
    {template:editor,operation:360,run:o=>writeBrief(o,editor,question,{parts})},
  ],async([answer])=>{
    draft=answer
    return {checkpoint:{index,fanOut:count,draft}}
  })
  if(!draft) throw new UnverifiedTask()
  return {previous:[...previous,editor],draft}
}

/** 文字协作的所有入口共用交付边界。每次恢复都核对原文区间、已完成的模板链和本人执行权。 */
export async function runWriting(context:TeamContext,question:string,route:'manual'|'parallel'|'assess') {
  const {turn,key}=context
  const {lease,policy,eventKey}=turn
  if(!lease || !policy || turn.sources?.length || turn.task || turn.refs.length || turn.prior ||
    turn.taskData || turn.additional?.length || turn.aspectRatio) throw new UnverifiedTask()
  const {decline,position}=teamRuntime(context)
  if(!question) return decline('请在协作指令后说明要完成的任务。','missing_context')
  if(route==='manual' && declinesBriefTeam(question))
    return decline('协作指令与本轮调用限制冲突，请确认是否启用协作。本轮没有外发。','missing_context')
  if(!validBrief(question,key,4000) || turn.project?.draft!==undefined && !validBrief(turn.project.draft,key,12000)) return decline('请去掉图片链接、保留标记或敏感内容后再发起文字协作。','forbidden')
  // 旧版在途断点仍按原模板链执行，不能因升级后出现同名指令而追加模型调用。
  const assignments=route==='manual' && (position().step===1 || record(lease.checkpoint) && ('fanOut' in lease.checkpoint || 'flow' in lease.checkpoint))
    ? parallelAssignments(question) : undefined
  if(assignments?.length===0)
    return decline('请在“并行分工”下一行起按 1.、2. 连续编号，每行一项，共 2 至 5 项不同任务。本轮没有外发。','missing_context')
  if(unparsedTeamList(assignments?.join('\n')??question)) return decline('无法核实清单，请去掉客户信息或引用，按名称、数量、单位重新提供。','missing_context')
  if(policy.maxSteps<2 || route==='manual' && policy.maxSteps<(assignments?.length??2)+2)
    return decline('当前执行上限不足以完成分工和最终校验，请缩小任务范围或联系管理员。')
  const constraints=briefConstraints(question)
  if(!constraints.clauses.length) return decline('请补充需要协作的任务要求。','missing_context')
  const index=constraintIndex(question,constraints)
  if(position().step===1 || record(lease.checkpoint) && 'flow' in lease.checkpoint) {
    const initial=startingPlan(question,index,assignments)
    if(initial && (route==='manual' || initial==='dynamic' && branchInput(question) && !structuredPlan(question) ||
      policy.maxSteps>=5 && !independentCalculation(question)))
      return writeWorkflow(context,question,constraints,index,initial,assignments)
  }
  const {batch}=teamRuntime(context,index)
  const {previous,draft}=assignments ? await parallelDraft(context,question,index,assignments) :
    await standardDraft(context,question,index,route)
  const final=await batch<QualityDecision>(previous,[
    {template:quality,operation:260,run:o=>checkBrief(o,question,constraints,draft)},
  ],async([result],db,[step])=>{
    // 模型的通过或修订不能覆盖确定性矛盾。挂起的问题只交付本地提示，不展示被拒绝的草稿。
    const {answer,reason}=result.action==='clarify'?{answer:result.answer,reason:'clarify' as const}:
      finalizeBrief(question,constraints,result.answer)
    const {event,operation}=outcomes[reason?'clarify':result.action]
    if(reason) await recordDeliveryIssue(db,eventKey,step,reason)
    else await recordAgentStep(db,eventKey,step,event)
    return {answer,events:[taskEvent(operation)]}
  },0)
  if(!final) throw new UnverifiedTask()
  return final
}

async function standardDraft(context:TeamContext,question:string,index:ConstraintIndex,route:'manual'|'parallel'|'assess') {
  const {turn,key}=context
  const {lease,policy,eventKey}=turn
  if(!lease || !policy) throw new UnverifiedTask()
  const {batch,position}=teamRuntime(context,index)
  const capacity=()=>policy.maxSteps-position().extra
  // 旧并行任务可能已经提交了两份草稿。恢复第 3、4 步时仍按原入口和实际登记核对，不重走首稿。
  const direct=route!=='manual' && independentCalculation(question)
  const first=route==='assess' || policy.maxSteps<4 || direct && position().step<=2?assess:plan
  let saved=lease.checkpoint
  if(position().step>1 && (!record(saved) || saved.first!==first || !isDeepStrictEqual(saved.index,index)))
    throw new UnverifiedTask()
  function checkpoint(data:{plan:string;risks?:string}|{draft:string}) {
    saved={index,first,...data}
    return {checkpoint:saved}
  }

  if(position().step===1 && first===plan) {
    await batch<string>([],[
      {template:plan,operation:190,run:o=>writeBrief(o,plan,question)},
      {template:risk,operation:200,run:o=>writeBrief(o,risk,question)},
    ],async([plan,risks],db,[step])=>{
      if(route==='parallel') await recordAgentStep(db,eventKey,step,'auto_team')
      return checkpoint({plan,risks})
    },2)
  } else if(position().step===1) {
    await batch<Decision>([],[{template:assess,operation:220,run:o=>assessBrief(o,question,direct)}],
      async([decision],db,[step])=>{
        if(direct || !decision.review || capacity()<4) return checkpoint({draft:decision.draft})
        await recordAgentStep(db,eventKey,step,'auto_team')
        return checkpoint({plan:decision.draft})
      },1)
  }

  if(position().step===2 && first===assess && fields(saved,['index','first','plan'])) {
    const draft=saved.plan
    if(route!=='assess' || !validBrief(draft,key,1800) || policy.maxSteps<4) throw new UnverifiedTask()
    await batch<string>([assess],[{template:risk,operation:200,run:o=>writeBrief(o,risk,question)}],
      async([risks])=>checkpoint({plan:draft,risks}),2)
  }
  if(position().step===3) {
    if(!fields(saved,['index','first','plan','risks']) ||
      !validBrief(saved.plan,key,1800) || !validBrief(saved.risks,key,1800) || policy.maxSteps<4)
      throw new UnverifiedTask()
    const drafts={plan:saved.plan,risks:saved.risks}
    await batch<string>([first,risk],[
      {template:editor,operation:210,run:o=>writeBrief(o,editor,question,drafts)},
    ],async([draft])=>checkpoint({draft}),1)
  }

  const step=position().step
  const short=step===2 && first===assess
  if((!short && step!==4) || !fields(saved,['index','first','draft']) ||
    !validBrief(saved.draft,key,short?1800:12000)) throw new UnverifiedTask()
  return {previous:short?[assess]:[first,risk,editor],draft:saved.draft}
}
