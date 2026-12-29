import { fields } from '../../packages/contracts/memory.ts'
import type { TaskCall, TaskToolName } from '../../packages/contracts/task-tools.ts'
import { UnverifiedTask } from './agent-recovery.ts'
import { recordAgentStep } from './agent-settings-runtime.ts'
import { digest } from './memory-store.ts'
import { teamRuntime, type TeamContext } from './team-runtime.ts'
import { assignTeam, reviewError, reviewTeam, runSpecialist } from './team-model.ts'
import { taskEvent, type taskPlanner } from './task-planner.ts'
import { taskPlan, runTaskTool } from './task-tools.ts'
import { teamInstruction } from './team-instruction.ts'

const coordinator=21,reviewer=25
const roles={
  calculate:{template:22,operation:150,tool:30},
  aggregate_data:{template:22,operation:150,tool:40},
  sort_filter:{template:22,operation:150,tool:70},
  compare_data:{template:23,operation:160,tool:50},
  find_duplicates:{template:23,operation:160,tool:60},
  generate_table:{template:24,operation:170,tool:90},
} as const
type Job=keyof typeof roles
type Planner=ReturnType<typeof taskPlanner>

function approved(names:readonly TaskToolName[]):names is readonly Job[] {
  return names.length>0 && names.length<=5 && new Set(names).size===names.length &&
    names.every(name=>Object.hasOwn(roles,name))
}

// 自动分工将确定性的算术交给网关，至少保留两路独立角色。显式分工和旧断点沿用原协议。
function localWork(names:readonly TaskToolName[]) {
  return names.filter((name):name is 'aggregate_data'|'sort_filter'=>name==='aggregate_data' || name==='sort_filter')
    .slice(0,Math.max(0,names.length-2))
}

/** 显式委派或至少三项必要工作。简单任务、需动态查偏好及旧的单智能体断点保持原路径。 */
export function useTeam(context:TeamContext,planner:Planner) {
  const {turn}=context
  if(!turn.policy || !turn.lease || turn.recoveryVersion!==3 || !turn.verifySource || turn.selected) return false
  if(turn.lease.step>1) return !Array.isArray(turn.lease.checkpoint)
  const required=planner.pending()
  if(teamInstruction(turn.text)!==undefined) return true
  return required.length>=3 && required.length-localWork(required).length+2<=turn.policy.maxSteps && !planner.needsPreference()
}

/** 专业角色只交原生调用，网关核对实际执行权限。断点只保留已分配的顺序和工具结果摘要。 */
export async function runTeamTask(context:TeamContext,planner:Planner) {
  const {turn,signal}=context
  const {lease,policy,task,eventKey}=turn
  const required=planner.pending()
  if(!lease || !policy || !task || !approved(required)) throw new UnverifiedTask()
  const runtime=teamRuntime(context)
  const start=runtime.position().step,saved=lease.checkpoint
  const automatic=teamInstruction(turn.text)===undefined
  const legacy=start!==1 && saved!==null && typeof saved==='object' && 'team' in saved && saved.team===1
  const local:Job[]=automatic && !legacy?localWork(required):[]
  const remote=required.filter(name=>!local.includes(name))
  const version=local.length?2:1
  if(remote.length+2>policy.maxSteps)
    return runtime.decline('协作所需的步骤超过当前上限，请减少任务要求或改用普通对话。')
  if(planner.needsPreference())
    return runtime.decline('请直接说明需要的排列顺序，协作角色不会代查个人偏好。','missing_context')
  const text=task.directives+'，'+(teamInstruction(turn.text)??turn.text)
  const allowed=taskPlan(text,task.input)
  if(required.some(name=>!allowed.includes(name) || !policy.tools[name])) throw new UnverifiedTask()
  const verify=(order:unknown):Job[]=>{
    if(!Array.isArray(order) || order.length!==remote.length || !approved(order) ||
      order.some(name=>!remote.includes(name) || !allowed.includes(name) || !policy.tools[name]))
      throw new UnverifiedTask()
    return order
  }
  const collect=(name:Job)=>({name,data:runTaskTool(name,task.input,text)})
  const results:ReturnType<typeof collect>[]=[]
  let order:Job[]
  if(start===1) {
    const assigned:Job[]=[]
    await runtime.batch<TaskToolName[]>([],[{template:coordinator,operation:140,
      run:options=>assignTeam(options,remote)}],async ([names],db,[step])=>{
        assigned.push(...verify(names))
        const events=[]
        if(automatic) await recordAgentStep(db,eventKey,step,'auto_team')
        if(local.length) events.push(taskEvent(240))
        for(const name of local) {
          signal.throwIfAborted()
          const begin=performance.now()
          results.push(collect(name))
          await recordAgentStep(db,eventKey,step,'tool',performance.now()-begin,name)
          events.push(taskEvent(roles[name].tool))
        }
        const proof=local.length?{receipt:digest(JSON.stringify(results))}:{}
        return {checkpoint:{team:version,order:assigned,...proof},events}
      },remote.length+1)
    order=assigned
  } else {
    if(start!==2 && start!==remote.length+2 ||
      !fields(saved,start===2 && !local.length?['team','order']:['team','order','receipt']) || saved.team!==version)
      throw new UnverifiedTask()
    order=verify(saved.order)
    results.push(...local.map(collect))
    if(start===2 && local.length && saved.receipt!==digest(JSON.stringify(results))) throw new UnverifiedTask()
  }
  if(start<=2) {
    await runtime.batch<TaskCall>([coordinator],order.map(name=>({...roles[name],
      run:options=>runSpecialist(options,name)})),async(calls,db,steps)=>{
      const events=[]
      for(const [index,name] of order.entries()) {
        signal.throwIfAborted()
        if(calls[index]?.name!==name || !policy.tools[name]) throw new UnverifiedTask()
        const begin=performance.now()
        results.push(collect(name))
        await recordAgentStep(db,eventKey,steps[index],'tool',performance.now()-begin,name)
        events.push(taskEvent(roles[name].tool))
      }
      return {checkpoint:{team:version,order,receipt:digest(JSON.stringify(results))},events}
    },1)
  } else {
    results.push(...order.map(collect))
    if(!fields(saved,['team','order','receipt']) || saved.receipt!==digest(JSON.stringify(results)))
      throw new UnverifiedTask()
  }
  const previous=[coordinator,...order.map(name=>roles[name].template)]
  const draft=planner.deliver('')
  if(!draft.verified) throw new UnverifiedTask()
  // 只有明确授权返回逐行结果的工具，才允许把明细稿交给复核。其他分支在本地补全排版。
  const reviewDraft=order.includes('generate_table') || order.includes('sort_filter') || order.includes('calculate')
    ? draft.answer : JSON.stringify(results.find(item=>item.name==='aggregate_data')?.data)
  const report={results,draft:reviewDraft}
  if(reviewError(report,context.key))
    return runtime.decline('资料过长或包含不适合发送的内容，已停止协作复核。请精简清单后重试。','forbidden')
  const answer=await runtime.batch<string>(previous,[{template:reviewer,operation:180,
    run:options=>reviewTeam(options,report)}],async ([candidate],db,[step])=>{
    const final=planner.deliver(candidate)
    if(!final.verified) throw new UnverifiedTask()
    const events=[taskEvent(80)]
    if(final.corrected) {
      await recordAgentStep(db,eventKey,step,'correction')
      events.push(taskEvent(110))
    }
    return {answer:final.answer,used:final.used,events:[...events,taskEvent(130)]}
  },0)
  if(!answer) throw new UnverifiedTask()
  return answer
}
