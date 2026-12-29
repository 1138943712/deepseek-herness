import { fields,positive } from './memory.ts'
import { planTitles,type ChatProgress,type PlanEvent } from './chat-progress.ts'
import { lessonOptions } from './work-records.ts'

/** 断点状态只在原阶段 10、20 下有意义。待暂停表示当前已登记的批次仍需收齐回执。 */
export const controlStates={Running:10,Pausing:20,Paused:30} as const
export const controlActions={Pause:10,Continue:20,Cancel:30} as const
export const pausedChat='本轮已请求暂停，请到任务中心查看进度或继续执行。'
export type Clarification={people?:number;amount?:string}
export function validInputs(raw:unknown,code?:number):raw is Clarification {
  if(!fields(raw,['people','amount']) && !fields(raw,['people']) && !fields(raw,['amount'])) return false
  if('people' in raw && (!positive(raw.people) || raw.people>99999)) return false
  if('amount' in raw && (typeof raw.amount!=='string' || !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/u.test(raw.amount))) return false
  return code===undefined || code===('people' in raw?'amount' in raw?490:470:480)
}
export type ControlCommand={
  answer?:Clarification
  id:string
  versionNo:number
  actionCode:typeof controlActions[keyof typeof controlActions]
  amendment?:string
}
export type RunControl={
  id:string
  versionNo:number
  stateCode:typeof controlStates[keyof typeof controlStates]
  canPause:boolean
  canAmend:boolean
  canChangePeople?:boolean
  revisionCost?:{minimum:number;limit:number}
  waitCode?:470|480|490|500
  until:string
}
export interface RunMonitor {
  control:RunControl|null
  groups:(Pick<PlanEvent,'groupNo'|'titleCode'|'after'> & {phaseCode:10|20|30|null})[]
}

const identity=(v:unknown)=>typeof v==='string' && /^[0-9a-f]{64}$/u.test(v)
export function isAmendment(value:unknown):value is string {
  return typeof value==='string' && (lessonOptions.includes(value) ||
    /^人数改[成为][1-9]\d{0,4}人(?:[，,]预算不变)?$/u.test(value))
}

/** 只接收本人的有限修订指令。应用层仍须核验原文、可修改阶段和剩余预算。 */
export function isControlCommand(value:unknown):value is ControlCommand {
  if(!fields(value,['id','versionNo','actionCode']) &&
    !fields(value,['id','versionNo','actionCode','answer']) &&
    !fields(value,['id','versionNo','actionCode','amendment'])) return false
  return identity(value.id) && positive(value.versionNo) &&
    (value.actionCode===controlActions.Pause || value.actionCode===controlActions.Continue ||
      value.actionCode===controlActions.Cancel) &&
    (!('answer' in value) || value.actionCode===controlActions.Continue && validInputs(value.answer)) &&
    (!('amendment' in value) || value.actionCode===controlActions.Continue && isAmendment(value.amendment))
}

export function isRunMonitor(value:unknown):value is RunMonitor {
  if(!fields(value,['groups','control']) || !Array.isArray(value.groups) || value.groups.length>5) return false
  const groups=value.groups
  if(!groups.every((group,i)=>fields(group,['groupNo','titleCode','after','phaseCode']) &&
      group.groupNo===i+1 && positive(group.titleCode) && Object.hasOwn(planTitles,group.titleCode) &&
      (group.phaseCode===null || group.phaseCode===10 || group.phaseCode===20 || group.phaseCode===30) &&
      Array.isArray(group.after) && new Set(group.after).size===group.after.length &&
      group.after.every(n=>positive(n) && n!==group.groupNo && n<=groups.length))) return false
  const c=value.control
  if(c===null) return true
  const keys=['id','versionNo','stateCode','canPause','canAmend','until']
  if(c && typeof c==='object' && 'waitCode' in c) {
    if(![470,480,490,500].some(n=>n===c.waitCode) || !('stateCode' in c) || c.stateCode!==30 ||
      !('canAmend' in c) || c.canAmend!==false) return false
    keys.push('waitCode')
  }
  if(c && typeof c==='object' && 'revisionCost' in c) {
    const v=c.revisionCost
    if(!fields(v,['minimum','limit']) || !positive(v.minimum) || v.minimum>64 || !positive(v.limit) || v.limit>32 ||
      !('canChangePeople' in c) || !('canAmend' in c) || !c.canAmend || c.canChangePeople!==(v.minimum<=v.limit)) return false
    keys.push('revisionCost')
  }
  return (fields(c,keys) || fields(c,[...keys,'canChangePeople']) && typeof c.canChangePeople==='boolean' &&
    (!c.canChangePeople || c.canAmend===true)) &&
    identity(c.id) && positive(c.versionNo) && (c.stateCode===10 || c.stateCode===20 || c.stateCode===30) &&
    typeof c.canPause==='boolean' && (!c.canPause || c.stateCode===10) &&
    typeof c.canAmend==='boolean' && (!c.canAmend || c.stateCode===30 && value.groups.length>0) &&
    typeof c.until==='string' && /Z$/u.test(c.until) && Number.isFinite(Date.parse(c.until))
}

export function pauseRequested(events:readonly ChatProgress[]) {
  const last=events.findLast(e=>e.kindCode===50 && [400,410,420].includes(e.operationCode))
  return last?.kindCode===50 && last.operationCode===400
}
