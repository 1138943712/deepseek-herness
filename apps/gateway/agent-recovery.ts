import { replay,requiredSteps } from './team-flow.ts'
import { isDeepStrictEqual } from 'node:util'
import { cappedPolicy,allocateSteps } from './task-limits.ts'
import { isAttempts,positions,type Attempt } from './team-attempts.ts'
import { missingInputs,withInputs } from './agent-clarify.ts'
import { isAmendment,pausedChat,pauseRequested,validInputs,type Clarification } from '../../packages/contracts/run-control.ts'
import { isWorkId } from '../../packages/contracts/work-records.ts'
import { projectAnchor, prepareProject } from './project-session.ts'
import { hasWork, lessonRevision, saveWork } from './work-records.ts'
import { teamInstruction } from './team-instruction.ts'
import type { ConstraintIndex } from './team-constraints.ts'
import { retryRead } from './task-read.ts'
import { isAgentPolicy, type AgentPolicy } from '../../packages/contracts/agent-settings.ts'
import { readAgentPolicy,recordAgentStep } from './agent-settings-runtime.ts'
import { intentRoute } from './intent-route.ts'
import { needsTaskHistory,parseTask,maxTaskMessages } from './task-context.ts'
import { StaleToolReceipt } from './agent-tools.ts'
import { selection } from './image-selection.ts'
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes,randomUUID} from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import type { PoolClient } from 'pg'
import { RunStage as Stage, RecoveryStatus, isAgentSource, isRecoveryData, type RecoveryData } from '../../packages/contracts/agent-recovery.ts'
import { isChatProgress, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { fields, memoryId, positive, record, type Input, type Reference } from '../../packages/contracts/memory.ts'
import { memoryDirectives, priorTaskData, type Scope } from '../../packages/contracts/memory-rules.ts'
import type { Binding, Store } from './store.ts'
import { digest, memoryStore } from './memory-store.ts'
import type { Turn } from './chat-service.ts'

/** 只有经核验的工作区才能回读本人原消息。断点不包含原问题、历史聊天和规则正文。 */
export interface AgentLease {
  marker:string
  inputHash?:string
  owner:string
  revision:string
  step:number
  remaining:number
  progress:ChatProgress[]
  checkpoint?:unknown
  attempts?:Attempt[]
  amendment?:string
  answerInputs?:Clarification
  peopleClause?:number
  supportsAmendment?:boolean
  paused?:boolean
  focusKey?:string
}
export class UnverifiedTask extends Error {}
export class RunPaused extends Error {}
class UserStopped extends Error {}

/** 回执与请求账本分别结算。只有首次成功写入终态的执行者登记停止原因。 */
export async function settleRunStop(db:PoolClient,turn:Turn,step:number,signal:AbortSignal,
  reason:'timeout'|'unconfirmed'|'unavailable'|'cancelled'|'budget'|'stale') {
  const lease=turn.lease
  if(!lease) return
  if(signal.aborted && signal.reason instanceof UserStopped) {
    await closeRun(db,turn.binding,lease.marker,Stage.Cancelled,lease.owner)
    return
  }
  const cause=reason==='cancelled' ? 'unconfirmed' : reason
  const stage=cause==='stale' ? Stage.Invalidated : Stage.Unconfirmed
  if(await closeRun(db,turn.binding,lease.marker,stage,lease.owner) && turn.policy)
    await recordAgentStep(db,turn.eventKey,step,cause)
}
interface Data {
  attempts?:Attempt[]
  answerInputs?:Clarification
  peopleClause?:number
  supportsAmendment?:boolean
  control?:{amendment:string}
  anchor?:string|null
  recoveryVersion?:2|3
  policy?:AgentPolicy
  sources?:Turn["sources"]
  requiresPrior?:boolean
  prior?:Turn['prior']
  refs: Reference[]
  scope?:Scope
  focusKey?:string
  checkpoint?:unknown
}
function isData(raw:unknown): raw is Data {
  if(!record(raw) || raw.recoveryVersion!==undefined && raw.recoveryVersion!==2 && raw.recoveryVersion!==3 || !Array.isArray(raw.refs) || raw.refs.length>10 ||
    !raw.refs.every(item=>fields(item,['memoryId','versionNo']) && memoryId(item.memoryId) && positive(item.versionNo))) return false
  if(raw.answerInputs!==undefined && (raw.recoveryVersion!==3 || !validInputs(raw.answerInputs))) return false
  if(raw.attempts!==undefined && (raw.recoveryVersion!==3 || !isAttempts(raw.attempts))) return false
  if(raw.peopleClause!==undefined && (!positive(raw.peopleClause) || raw.peopleClause>20 || !raw.supportsAmendment)) return false
  if(raw.supportsAmendment!==undefined && (raw.supportsAmendment!==true || raw.recoveryVersion!==3)) return false
  if(raw.control!==undefined && (!raw.supportsAmendment || !fields(raw.control,['amendment']) ||
    !isAmendment(raw.control.amendment))) return false
  if(raw.anchor!=null && !isWorkId(raw.anchor)) return false
  if(raw.recoveryVersion===3 && (!isAgentPolicy(raw.policy)||!validSources(raw.sources))) return false
  if(raw.focusKey!==undefined && (typeof raw.focusKey!=='string'||!/^[a-f0-9]{64}$/.test(raw.focusKey))) return false
  if(raw.prior!==undefined && (!fields(raw.prior,['eventId','hash']) || typeof raw.prior.eventId!=='string'
    || !raw.prior.eventId || raw.prior.eventId.length>256 || /\p{Cc}/u.test(raw.prior.eventId)
    || typeof raw.prior.hash!=='string' || !/^[a-f0-9]{64}$/.test(raw.prior.hash))) return false
  const scope=raw.scope
  return !scope || fields(scope,['category','shop','purpose','product','platform']) &&
    Object.values(scope).every(v=>typeof v==='string'&&v.length<=96)
}
export async function activeRevision(db:PoolClient,employee:string) {
  const {rows}=await db.query<{revision:string}>(`SELECT coalesce(string_agg(
    memory_id::text || ':' || version_no::text, ',' ORDER BY memory_id),'') AS revision
    FROM app.memory_version WHERE employee_id=$1 AND status_code=20`,[employee])
  const styles=await lessonRevision(db,employee)
  return styles?digest(rows[0].revision,styles):digest(rows[0].revision)
}

// 使用独立派生密钥，绑定账号、原消息、记忆版本与步骤。换实例或密钥轮换后旧断点失效。
const token=()=>readFileSync('/run/secrets/memory_token','utf8').trim()
function context(binding:Binding,event:string,revision:string,step:number) {
  const aad=Buffer.from(JSON.stringify([binding.employeeId,binding.version,event,revision,step]))
  const key=Buffer.from(hkdfSync('sha256',token(),aad,'dsh-agent-run-v1',32))
  return {
    seal(value:unknown) {
      const iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',key,iv)
      cipher.setAAD(aad)
      return Buffer.concat([iv,cipher.update(JSON.stringify(value),'utf8'),cipher.final(),cipher.getAuthTag()])
    },
    open(value:Buffer):unknown {
      const decipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12))
      decipher.setAAD(aad)
      decipher.setAuthTag(value.subarray(-16))
      return JSON.parse(Buffer.concat([decipher.update(value.subarray(12,-16)),decipher.final()]).toString())
    },
  }
}

function validSources(value:unknown):value is NonNullable<Turn['sources']> {
  return Array.isArray(value) && value.length<maxTaskMessages && value.every(ref=>
    fields(ref,['eventId','hash']) && typeof ref.eventId==='string' && !!ref.eventId &&
    ref.eventId.length<=256 && !/\p{Cc}/u.test(ref.eventId) && typeof ref.hash==='string' &&
    /^[a-f0-9]{64}$/u.test(ref.hash)) && new Set(value.map(ref=>ref.eventId)).size===value.length
}

/** 只沿用紧邻的、已交付且仍有效的本人任务。新话题、取消、过期或撤权都切断引用链。 */
async function taskSources(db:PoolClient,turn:Turn,revision:string,sessionId:string) {
  if(!needsTaskHistory(turn.text)) return []
  const {binding,eventKey,sessionKey}=turn
  const {rows:[row]}=await db.query(`SELECT e.event_key, r.task_sources FROM app.memory_event e
    LEFT JOIN app.agent_run r ON e.employee_id=r.employee_id AND e.event_key=r.event_key AND r.stage_code=40
      AND r.auth_version=$4 AND r.memory_revision=$5 AND r.changed_at>clock_timestamp()-interval '30 minutes'
    WHERE e.employee_id=$1 AND e.session_key=$2 AND e.event_key<>$3
    ORDER BY e.created_at DESC,e.event_key DESC LIMIT 1`,[binding.employeeId,sessionKey,eventKey,binding.version,revision])
  if(!row?.task_sources) return []
  try {
    const refs=context(binding,row.event_key,revision,0).open(row.task_sources)
    if(validSources(refs) && refs.length && digest('chat',sessionId,refs.at(-1)!.eventId)===row.event_key) return refs
  } catch { /* 密钥轮换后要求重新提供数据。 */ }
  return []
}

export async function policyCurrent(db:PoolClient,turn:Turn) {
  return (!turn.policy || (await readAgentPolicy(db)).configVersion===turn.policy.configVersion) &&
    (!turn.anchor || await hasWork(db,turn.binding,turn.anchor,turn.lease?.revision,turn.text))
}

type ControlSource=Pick<Row,'event_key'|'memory_revision'|'step_no'|'checkpoint'>
// 只允许本人主动继续没有外部来源、记忆引用和项目依赖的文字分工。不能借调额改变工具或执行策略。
export async function budgetCheckpoint(db:PoolClient,binding:Binding,row:ControlSource & {config_version:number},current:AgentPolicy) {
  const cipher=context(binding,row.event_key,row.memory_revision,row.step_no)
  const data=cipher.open(row.checkpoint)
  if(row.step_no<=1 || !isData(data) || data.recoveryVersion!==3 || !data.policy || data.policy.configVersion!==row.config_version ||
    data.anchor!==undefined || data.sources?.length || data.refs.length || data.prior || data.requiresPrior ||
    !record(data.checkpoint) || !record(data.checkpoint.index) ||
    !(data.checkpoint.flow===1 || data.checkpoint.first===26 || data.checkpoint.first===29)) throw new UnverifiedTask()
  const {rows:[result]}=await db.query('SELECT app.agent_run_limits() AS limits')
  const latest=cappedPolicy(current,result.limits,'team')
  const policy={...data.policy,configVersion:current.configVersion}
  if(!isDeepStrictEqual(latest,policy)) throw new UnverifiedTask()
  return cipher.seal({...data,policy})
}

export function addInputs(binding:Binding,row:ControlSource,answer:Clarification) {
  const cipher=context(binding,row.event_key,row.memory_revision,row.step_no)
  const data=cipher.open(row.checkpoint)
  if(row.step_no!==1 || !isData(data) || data.recoveryVersion!==3 || data.answerInputs || data.control ||
    data.checkpoint || data.anchor!==undefined || data.sources?.length || data.refs.length || data.prior ||
    !validInputs(answer)) throw new UnverifiedTask()
  return cipher.seal({...data,answerInputs:answer})
}

// 同一断点未经派发就再次遇到预算拒绝，先移除连续的等待和继续，再检查剩余容量。
// 预算拒绝仍逐笔记录在 work_steps，控制版本使用该记录计算，不能复用旧指令。
function beforeBudgetWait(progress:ChatProgress[]) {
  let end=progress.length
  const at=(index:number,code:number)=>{
    const event=progress[index]
    return event.kindCode===50 && event.phaseCode===20 && event.operationCode===code
  }
  while(end>=3 && at(end-3,500) && at(end-2,400) && at(end-1,410)) end-=3
  const prior=progress.slice(0,end)
  if(prior.length<55) return prior
  // 较长的分工流水为后续合稿和终审预留空间。只省略已有对应结束记录的开始提示。
  const finished=new Set<number>()
  const omit=new Set<number>()
  for(let i=prior.length-1;i>=0;i--) {
    const e=prior[i]
    if(e.kindCode!==50 || e.operationCode===370) continue
    if(e.phaseCode!==10) finished.add(e.operationCode)
    else if(finished.delete(e.operationCode)) omit.add(i)
  }
  return prior.filter((_,i)=>!omit.has(i))
}

/** 仅冻结尚未登记的下一步。等待不消耗模型时限，恢复有效期和已完成分支均保持不变。 */
export async function waitAtCheckpoint(db:PoolClient,turn:Turn,operationCode:470|480|490|500,remaining:number) {
  const lease=turn.lease
  if(!lease || turn.recoveryVersion!==3 || !turn.policy || remaining<=0 || !await policyCurrent(db,turn) ||
    await activeRevision(db,turn.binding.employeeId)!==lease.revision) throw new UnverifiedTask()
  const events:ChatProgress[]=[{kindCode:50,operationCode,phaseCode:20},{kindCode:50,operationCode:400,phaseCode:20}]
  const ids=[turn.binding.employeeId,turn.eventKey,turn.binding.version,lease.owner,lease.step]
  const {rows:[current]}=await db.query<{progress:unknown}>(`SELECT progress FROM app.agent_run
    WHERE employee_id=$1 AND event_key=$2 AND auth_version=$3 AND execution_id=$4 AND step_no=$5 AND stage_code=10
    FOR UPDATE`,ids)
  if(!Array.isArray(current?.progress) || !current.progress.every(isChatProgress)) throw new UnverifiedTask()
  const base=operationCode===500?beforeBudgetWait(current.progress):current.progress
  if(base.length>=55) throw new UnverifiedTask()
  const updated=await db.query(`UPDATE app.agent_run r SET execution_id=gen_random_uuid(),
      progress=$6::jsonb,lease_until=recover_until,budget_ms=least(budget_ms,$7),changed_at=clock_timestamp()
    WHERE employee_id=$1 AND event_key=$2 AND auth_version=$3 AND execution_id=$4 AND step_no=$5 AND stage_code=10
      AND lease_until>clock_timestamp() AND recover_until>clock_timestamp()
      AND NOT EXISTS (SELECT FROM app.chat_usage u WHERE u.employee_id=r.employee_id AND u.event_key=r.event_key
        AND u.step_no>=r.step_no)`,[...ids,JSON.stringify([...base,...events]),remaining])
  if(updated.rowCount!==1) throw new UnverifiedTask()
  return events
}

function editable(binding:Binding,row:ControlSource) {
  const cipher=context(binding,row.event_key,row.memory_revision,row.step_no)
  const data=cipher.open(row.checkpoint)
  if(!isData(data) || !data.supportsAmendment || data.control || !data.attempts ||
    !record(data.checkpoint) || data.checkpoint.flow!==1 || data.refs.length || data.sources?.length || data.prior)
    return
  const layout=positions({step:row.step_no,attempts:data.attempts})
  if(!layout || layout.pending) return
  const {entries,index}=data.checkpoint
  const first=Array.isArray(entries)?entries[0]:undefined
  const base={cipher,data,canChangePeople:false}
  if(!data.policy || !data.peopleClause || !record(first) || !positive(first.measure) || first.people!==true ||
    !Array.isArray(entries) || !record(index) || !Array.isArray(index.clauses)) return base
  // 用实际依赖重放一次假设的修改。仅计算最少总步数，不创建调用、不改动当前断点。
  const projected=replay('dynamic',[...entries,{changed:data.peopleClause}],index.clauses.length,
    {...data.policy,maxSteps:64})
  if(!projected || projected.previous.length+1!==layout.step) return base
  const minimum=requiredSteps(projected)+layout.extra,limit=data.policy.maxSteps
  return {...base,canChangePeople:minimum<=limit,revisionCost:{minimum,limit}}
}

/** 旧版分工没有主动声明修订能力，不允许把修改指令交给会忽略它的执行器。 */
export function changesAllowed(binding:Binding,row:ControlSource) {
  try {
    const enabled=editable(binding,row)
    return {canAmend:!!enabled,canChangePeople:!!enabled?.canChangePeople,
      ...enabled && 'revisionCost' in enabled?{revisionCost:enabled.revisionCost}:{}}
  } catch {return {canAmend:false,canChangePeople:false}}
}

/** 只在员工已暂停的文字分工断点上附加一次指令，不修改原消息哈希、历史尝试或回执序号。 */
export function amendCheckpoint(binding:Binding,row:ControlSource,amendment:string) {
  const enabled=editable(binding,row)
  if(!enabled || !isAmendment(amendment) || amendment.startsWith('人数') && !enabled.canChangePeople)
    throw new UnverifiedTask()
  const {data,cipher}=enabled
  return cipher.seal({...data,control:{amendment}})
}

/** 与原消息去重记录一起提交。请求未登记前即使实例退出也可核对原事件。 */
export async function createRun(db:PoolClient,turn:Turn,marker:string,input:Input,prepare?:(turn:Turn,revision:string)=>void) {
  const {binding,eventKey,refs,scope}=turn
  const phase3=turn.recoveryVersion===3
  if(phase3) turn.policy??=await readAgentPolicy(db)
  const remaining=turn.policy?.budgetMs??50000
  const route=phase3 ? intentRoute(turn.text,turn.selected) : undefined
  if(route==='image') throw new UnverifiedTask()
  const requiresPrior=route!=='task' && !!turn.previousEventKey && !turn.omitHistory &&
    /刚才|接着|上面|上次|前面|上一(?:个|条|次|份)|继续|照旧|刚说|如上|照着|前文|按原来|它|另一张/u.test(turn.text)
  const revision=await activeRevision(db,binding.employeeId)
  if(phase3) turn.anchor=await projectAnchor(db,turn,revision)
  if(phase3 && route && turn.policy) turn.policy=await allocateSteps(db,turn.policy,turn.text,route,!!turn.anchor)
  if(phase3) turn.sources=turn.anchor===undefined && route==='task' ? await taskSources(db,turn,revision,input.sessionId) : []
  else if(!memoryDirectives(turn.text).discardHistory) prepare?.(turn,revision)
  const owner=randomUUID()
  const attempts:Attempt[]|undefined=phase3?[]:undefined
  const inputHash=digest(input.sessionId,input.eventId,input.text)
  const result=await db.query(`INSERT INTO app.agent_run(employee_id,event_key,marker,auth_version,
      memory_revision,input_hash,stage_code,step_no,budget_ms,execution_id,lease_until,recover_until,config_version,checkpoint,parent_work_id)
    SELECT $1,$2,$3,$4,$5,$6,10,1,$9,$7,clock_timestamp()+interval '15 seconds',
      clock_timestamp()+recovery_hours*interval '1 hour',config_version,$8,$10 FROM app.agent_settings WHERE singleton=1`,
    [binding.employeeId,eventKey,marker,binding.version,revision,inputHash,
     owner,context(binding,eventKey,revision,1).seal({attempts,anchor:turn.anchor,refs,scope,requiresPrior:turn.anchor===undefined && requiresPrior,prior:turn.prior,recoveryVersion:turn.recoveryVersion,sources:turn.sources,policy:turn.policy}),remaining,turn.anchor??null])
  if(result.rowCount!==1) throw Error('未取得断点恢复配置')
  return {marker,inputHash,owner,revision,step:1,remaining,progress:[],attempts}
}

/** 只允许同一执行者领取未登记的下一步。必须与 chat_usage 的唯一登记在同一短事务中。 */
export async function dispatch(db:PoolClient,turn:Turn,step:number,started:ChatProgress[]=[],index?:ConstraintIndex) {
  const lease=turn.lease
  if(!lease) return
  // 文字任务首批请求与约束索引同时登记。仅保存原文区间，已登记的批次不能重发。
  if(index && step!==1) throw new UnverifiedTask()
  const sealed=index?context(turn.binding,turn.eventKey,lease.revision,step).seal({index}):null
  const result=await db.query(`UPDATE app.agent_run SET stage_code=20,progress=progress || $6::jsonb,
      checkpoint=coalesce($7::bytea,checkpoint),
      lease_until=clock_timestamp()+$5*interval '1 millisecond',changed_at=clock_timestamp()
    WHERE employee_id=$1 AND event_key=$2 AND execution_id=$3 AND stage_code=10 AND step_no=$4
      AND lease_until>clock_timestamp() AND recover_until>clock_timestamp() AND budget_ms>0`,
    [turn.binding.employeeId,turn.eventKey,lease.owner,step,(turn.policy?.requestTimeoutMs??45000)+10000,JSON.stringify(started),sealed])
  if(result.rowCount!==1) throw Error('任务已停止或执行权已失效')
}

interface Outcome {attempts?:Attempt[]; waitMs?:number; batchSize?:number; answer?:string; used?:Reference[]; template?:number; checkpoint?:unknown; focusKey?:string; events?:ChatProgress[]}
/** 计量、只读工具回执和下一步一起提交，绝不在模型调用期间持锁。 */
export async function persistStep(db:PoolClient,turn:Turn,step:number,remaining:number,out:Outcome) {
  const lease=turn.lease
  if(!lease) return
  const {eventKey,binding}=turn
  // 一个并行批次只推进一次，批内每个模型请求独占一个用量序号。
  const width=out.batchSize??1
  if(!Number.isInteger(width) || width<1 || width>5 || width>1 && (!turn.policy || out.answer ||
    step+width>turn.policy.maxSteps)) throw new UnverifiedTask()
  const next=out.answer ? step : step+width
  const stage=out.answer ? Stage.WaitingDelivery : Stage.Ready
  const data:Data={attempts:out.attempts??lease.attempts,anchor:turn.anchor,sources:turn.sources,policy:turn.policy,recoveryVersion:turn.recoveryVersion,prior:turn.prior,refs:turn.refs,scope:turn.scope,checkpoint:out.checkpoint,focusKey:out.focusKey}
  if(lease.answerInputs) data.answerInputs=lease.answerInputs
  if(lease.supportsAmendment) data.supportsAmendment=true
  if(lease.peopleClause) data.peopleClause=lease.peopleClause
  if(lease.amendment) data.control={amendment:lease.amendment}
  if(!out.answer && (out.checkpoint===undefined || remaining<=0)) throw Error('缺少可继续的工具记录或已超时')
  // 待交付期间只保留采用的版本引用。原始规则和模型响应不进入计数表。
  let payload:unknown=out.answer && out.used?.length ? {answer:out.answer,used:out.used,template:out.template} : out.answer
  if(out.answer && turn.recoveryVersion) {
    const refs=[...(turn.sources??[])]
    if(turn.prior && !refs.some(ref=>ref.eventId===turn.prior!.eventId)) refs.push(turn.prior)
    if(!validSources(refs)) throw new UnverifiedTask()
    payload={answer:out.answer,used:out.used??[],template:out.template??1,refs,verified:false}
  }
  let sources:Buffer|null=null
  if(out.answer && turn.task && !turn.task.clarify && turn.task.intent!=='clear' && turn.source && lease.inputHash) {
    const refs=[...(turn.sources??[]).slice(turn.task.start),{eventId:turn.source.sourceMessageId,hash:lease.inputHash}]
    if(validSources(refs)) {
      const encoded=context(binding,eventKey,lease.revision,0).seal(refs)
      if(encoded.length<=16384) sources=encoded
    }
  }
  const saved=context(binding,eventKey,lease.revision,next).seal(payload??data)
  const result=await db.query(`UPDATE app.agent_run r SET stage_code=$5,step_no=$6,budget_ms=$7,checkpoint=$8,
      task_sources=$10,progress=progress || $9::jsonb,changed_at=clock_timestamp(),
      recover_until=CASE WHEN resumed_at IS NULL THEN clock_timestamp()+s.recovery_hours*interval '1 hour' ELSE recover_until END,
      config_version=CASE WHEN resumed_at IS NULL THEN s.config_version ELSE r.config_version END,
      execution_id=CASE WHEN $5::smallint=30 THEN NULL ELSE execution_id END,
      lease_until=CASE WHEN $5::smallint=30 THEN NULL ELSE clock_timestamp()+interval '10 seconds'+$11*interval '1 millisecond' END
    FROM app.agent_settings s WHERE singleton=1 AND r.employee_id=$1 AND event_key=$2 AND execution_id=$3
      AND step_no=$4 AND stage_code IN (10,20) AND recover_until>clock_timestamp() AND lease_until>clock_timestamp()
    RETURNING r.progress`,
    [binding.employeeId,eventKey,lease.owner,step,stage,next,remaining,saved,JSON.stringify(out.events??[]),sources,out.waitMs??0])
  if(result.rowCount!==1) throw Error('任务已撤销或过期')
  // 已登记批次照常入账。持有行锁时再检查暂停，移交执行权与持久化断点必须一起提交。
  if(stage===Stage.Ready && pauseRequested(result.rows[0].progress)) {
    const held=await db.query(`UPDATE app.agent_run SET execution_id=gen_random_uuid(),lease_until=recover_until
      WHERE employee_id=$1 AND event_key=$2 AND execution_id=$3 AND stage_code=10`,
      [binding.employeeId,eventKey,lease.owner])
    if(held.rowCount!==1) throw new UnverifiedTask()
    lease.paused=true
  }
  // 仅已通过终审的文字与逐字恢复的旧稿可以成为版本。未确认交付前由行策略隐藏。
  const checked=out.template===30 && out.events?.some(e=>e.kindCode===50 && e.phaseCode===20 &&
    (e.operationCode===270 || e.operationCode===280))
  if(out.answer && (checked || turn.project?.restore===out.answer))
    await saveWork(db,turn,out.answer,turn.project?.parentId,turn.project?.brief??teamInstruction(turn.text)??turn.text)
}

const clear=`checkpoint=NULL,execution_id=NULL,lease_until=NULL,changed_at=clock_timestamp()`
interface Answer {
  answer:string; used:Reference[]; template:number; refs?:NonNullable<Turn['sources']>; verified?:boolean
}
function delivery(binding:Binding,row:Row):Answer {
  const item=context(binding,row.event_key,row.memory_revision,row.step_no).open(row.checkpoint)
  if(typeof item==='string') return {answer:item,used:[],template:1}
  const guarded=fields(item,['answer','used','template','refs','verified'])
  if((!guarded && !fields(item,['answer','used','template'])) || typeof item.answer!=='string' || !positive(item.template)
      || !isData({refs:item.used})) throw Error('恢复结果格式有误')
  const answer={answer:item.answer,used:item.used as Reference[],template:item.template}
  if(!guarded) return answer
  if(!validSources(item.refs) || typeof item.verified!=='boolean') throw Error('恢复来源无效')
  return {...answer,refs:item.refs,verified:item.verified}
}

export async function closeRun(db:PoolClient,binding:Binding,marker:string,
  stage:typeof Stage.Cancelled|typeof Stage.Delivered|typeof Stage.Unconfirmed|typeof Stage.Invalidated,owner?:string) {
  if(stage===Stage.Delivered) {
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    const {rows:[row]}=await db.query<Row & {session_key:string}>('SELECT '+columns+`,session_key FROM app.agent_run r
      JOIN app.memory_event e USING(employee_id,event_key)
      WHERE employee_id=$1 AND marker=$2 AND auth_version=$3 AND stage_code=30 FOR UPDATE OF r`,
      [binding.employeeId,marker,binding.version])
    if(!row || row.expired || owner || row.memory_revision!==await activeRevision(db,binding.employeeId)) return false
    const {used,template,verified}=delivery(binding,row)
    if(verified===false) return false
    for(const ref of used) await memory.adopt({eventKey:row.event_key,sessionKey:row.session_key},ref,template)
  }
  const result=await db.query(`UPDATE app.agent_run SET stage_code=$3,task_sources=CASE WHEN $3::smallint=40 THEN task_sources END,`+clear+`
    WHERE employee_id=$1 AND marker=$2 AND auth_version=$4 AND ($5::uuid IS NULL OR execution_id=$5)
      AND (stage_code=30 AND $3::smallint IN (40,50) OR stage_code IN (10,20) AND $3::smallint<>40) RETURNING event_key,step_no`,
    [binding.employeeId,marker,stage,binding.version,owner??null])
  if(result.rowCount===1 && stage===Stage.Cancelled) {
    const row=result.rows[0]
    await recordAgentStep(db,row.event_key,row.step_no,'cancelled')
  }
  return result.rowCount===1
}
const stopped=new Map<number,string>([
  [Stage.Delivered,'本轮结果已送达，请查看原对话。'],
  [Stage.Cancelled,'本轮已取消。'],
  [Stage.Unconfirmed,'本轮请求结果待核实，不会自动重发。'],
  [Stage.Expired,'本轮恢复时间已过，不再调用模型。'],
  [Stage.Invalidated,'原消息、授权或记忆已变化，本轮已停止。'],
])
interface Row {
  event_key:string; marker:string; stage_code:number; step_no:number; memory_revision:string
  progress:unknown; checkpoint:Buffer; expired:boolean; input_hash:string; task_sources:Buffer|null
}
const columns='event_key,marker,stage_code,step_no,memory_revision,progress,checkpoint,input_hash,task_sources,recover_until<=clock_timestamp() AS expired'
export async function readReceipt(db:PoolClient,binding:Binding,marker:string,
  inspect?:(row:Row,saved:Answer)=>boolean):Promise<RecoveryData|undefined> {
  await memoryStore(db,binding.employeeId,randomUUID()).lock()
  const {rows:[row]}=await db.query<Row>('SELECT '+columns+` FROM app.agent_run
    WHERE employee_id=$1 AND marker=$2 AND auth_version=$3 FOR SHARE`,[binding.employeeId,marker,binding.version])
  if(!row) return
  let statusCode:RecoveryData['statusCode']=RecoveryStatus.Stopped
  let reply=stopped.get(row.stage_code)??''
  if(!reply) {
    if(row.expired) reply='本轮恢复时间已过，不再调用模型。'
    else if(row.memory_revision!==await activeRevision(db,binding.employeeId)) reply='记忆已变化，本轮已停止。'
    else if(row.stage_code===Stage.WaitingDelivery) {
      try {
        const saved=delivery(binding,row)
        if(inspect && !inspect(row,saved) || saved.verified===false) statusCode=RecoveryStatus.Working
        else {
          reply=saved.answer
          statusCode=RecoveryStatus.Completed
        }
      } catch {
        await db.query('UPDATE app.agent_run SET stage_code=80,task_sources=NULL,'+clear+' WHERE employee_id=$1 AND marker=$2 AND stage_code=30',
          [binding.employeeId,marker])
        reply='无法核实原答复，本轮已停止。'
      }
    } else if(row.stage_code===Stage.Sending||row.stage_code===Stage.Ready) statusCode=RecoveryStatus.Working
  }
  // 批次开始时就登记角色，便于断流后看到在途分工。取消或租约过期也要关闭尚未结束的角色。
  const progress=row.progress
  if(statusCode===RecoveryStatus.Stopped && Array.isArray(progress) && progress.every(isChatProgress)) {
    // 暂停指令不是角色回执；取消时仍须关闭暂停前已经登记、尚未返回的分工。
    const active=progress.filter(item=>item.kindCode===50 && item.operationCode!==370)
      .filter(item=>item.operationCode>=140 && ![400,410,420].includes(item.operationCode))
    const lastEnd=active.findLastIndex(item=>item.phaseCode!==10)
    for(const event of active.slice(lastEnd+1)) progress.push({...event,phaseCode:30})
  }
  const result={statusCode,reply,progress}
  if(!isRecoveryData(result)) throw Error('恢复状态异常')
  return result
}

async function confirmAnswer(db:PoolClient,binding:Binding,row:Row,saved:Answer) {
  if(saved.verified!==false) return
  const checkpoint=context(binding,row.event_key,row.memory_revision,row.step_no).seal({...saved,verified:true})
  await db.query(`UPDATE app.agent_run SET checkpoint=$4 WHERE employee_id=$1 AND marker=$2 AND checkpoint=$3
    AND stage_code=30 AND recover_until>clock_timestamp()`,[binding.employeeId,row.marker,row.checkpoint,checkpoint])
}

/** 冷恢复先读取待交付断点，再到工作区复核原话。网络查询期间不持有数据库连接或员工锁。 */
export async function recoverReceipt(store:Pick<Store,'transaction'>,binding:Binding,marker:string,source:Source=workspaceSource) {
  let pending:{row:Row;saved:Answer;refs:NonNullable<Turn['sources']>}|undefined
  const first=await store.transaction(binding,db=>readReceipt(db,binding,marker,(row,saved)=>{
    let refs=saved.refs
    if(!refs && row.task_sources) {
      // v15 旧清单只在 task_sources 保存沿用的来源，最后一项是本轮原消息。
      const old=context(binding,row.event_key,row.memory_revision,0).open(row.task_sources)
      if(!validSources(old) || !old.length || old.at(-1)?.hash!==row.input_hash) throw new UnverifiedTask()
      refs=old.slice(0,-1)
    }
    if(!refs) return true
    pending={row,saved,refs}
    return false
  }))
  if(!pending) return first
  const {row,saved,refs}=pending
  const current=await source(marker).catch(()=>undefined)
  if(current===undefined) return first
  let valid=!!current && isAgentSource(current) && digest('chat',current.sessionId,current.eventId)===row.event_key
    && digest(current.sessionId,current.eventId,current.text)===row.input_hash
  if(valid && current) {
    const prior=await Promise.all(refs.map(ref=>source(marker,ref.eventId).catch(()=>undefined)))
    if(prior.some(input=>input===undefined)) return first
    valid=prior.every((input,i)=>!!input && isAgentSource(input) && input.sessionId===current.sessionId
      && input.eventId===refs[i].eventId && input.eventId!==current.eventId && digest(input.sessionId,input.eventId,input.text)===refs[i].hash)
  }
  return store.transaction(binding,async db=>{
    await memoryStore(db,binding.employeeId,randomUUID()).lock()
    if(valid) await confirmAnswer(db,binding,row,saved)
    else await db.query('UPDATE app.agent_run SET stage_code=80,task_sources=NULL,'+clear+
      ' WHERE employee_id=$1 AND marker=$2 AND auth_version=$3 AND stage_code=30',[binding.employeeId,marker,binding.version])
    return readReceipt(db,binding,marker)
  })
}

/** 404/暂时不可达可稍后再读工作区。410 表示原事件已删除、取消或身份不匹配。 */
type Source = (marker:string,priorEventId?:string)=>Promise<Input|null|undefined>
export const workspaceSource:Source=(marker,priorEventId)=>new Promise((resolve,reject)=>{
  const req=request({socketPath:'/run/relay/agent.sock',path:'/api/v1/agent/source',method:'POST',
    signal:AbortSignal.timeout(3000),headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json'}},res=>{
    let body=''
    res.setEncoding('utf8')
    res.on('data',part=>{
      body+=part
      if(body.length>32768) res.destroy(Error('消息过长'))
    })
    res.once('error',reject)
    res.once('end',()=>{
      if(res.statusCode!==200) return resolve(res.statusCode===410 ? null : undefined)
      try {
        const value:unknown=JSON.parse(body)
        resolve(fields(value,['code','data','message']) && value.code===200 && isAgentSource(value.data) ? value.data : null)
      } catch {resolve(null)}
    })
  })
  req.on('error',reject)
  req.end(JSON.stringify({marker,priorEventId}))
})

interface Claim extends Row {
  execution_id:string; budget_ms:number; input_hash:string
}
async function claimRun(db:PoolClient,binding:Binding) {
  const args=[binding.employeeId,binding.version]
  await db.query(`UPDATE app.agent_run SET task_sources=NULL WHERE employee_id=$1 AND task_sources IS NOT NULL
    AND (stage_code NOT IN (30,40) OR stage_code=40 AND changed_at<=clock_timestamp()-interval '30 minutes')`,[binding.employeeId])
  await db.query(`WITH ended AS (
    UPDATE app.agent_run SET stage_code=CASE WHEN stage_code=20 THEN 60 ELSE 70 END,`+clear+`
    WHERE employee_id=$1 AND auth_version=$2 AND stage_code IN (10,20,30)
      AND (recover_until<=clock_timestamp() OR (stage_code=20 AND lease_until<=clock_timestamp()))
    RETURNING employee_id,event_key,step_no,stage_code)
    UPDATE app.chat_usage u SET status_code=30 FROM ended e
      WHERE e.stage_code=60 AND u.employee_id=e.employee_id AND u.event_key=e.event_key
        AND u.step_no>=e.step_no AND u.status_code=10`,args)
  const {rows}=await db.query<Claim>(`WITH pending AS (
      SELECT marker AS next_marker FROM app.agent_run
        WHERE employee_id=$1 AND auth_version=$2 AND stage_code=10 AND lease_until<=clock_timestamp()
         AND recover_until>clock_timestamp() ORDER BY lease_until LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE app.agent_run SET execution_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '12 seconds',
      resumed_at=coalesce(resumed_at,clock_timestamp())
    FROM pending WHERE employee_id=$1 AND marker=next_marker
    RETURNING `+columns+',execution_id,budget_ms',args)
  return rows[0]
}

/** 公开请求不能启动或复活一个任务。只有已认证工作区的原消息和未发送的断点才允许继续。 */
export function recoveryWorker(store:Store,respond:(turn:Turn,signal:AbortSignal,progress?:(event:ChatProgress)=>void)=>Promise<string>,source:Source=workspaceSource) {
  const running=new Map<string,AbortController>()
  async function run(turn:Turn,progress?:(event:ChatProgress)=>void) {
    const marker=turn.lease!.marker
    if(running.has(marker)) throw Error('本轮已有执行者')
    const controller=new AbortController()
    running.set(marker,controller)
    let retried=0
    async function verifiedRead(eventId?:string) {
      if(!turn.policy) return source(marker,eventId).catch(()=>undefined)
      const step=turn.lease!.step
      return retryRead(async()=>{
        const value=await source(marker,eventId)
        if(value===undefined) throw Object.assign(Error('原消息暂不可用'),{code:'EAGAIN'})
        return value
      },controller.signal,turn.policy.readRetries-retried,async()=>{
        if(retried>=turn.policy!.readRetries) throw Error('本轮只读重试额度已用完')
        retried++
        await store.transaction(turn.binding,db=>recordAgentStep(db,turn.eventKey,step,'retry'))
      }).catch(()=>undefined)
    }
    async function verifySource() {
      controller.signal.throwIfAborted()
      const current=await verifiedRead()
      if(current===undefined) throw Error('暂时无法核实原消息')
      if(!current || !isAgentSource(current) || turn.eventKey!==digest('chat',current.sessionId,current.eventId) ||
        turn.lease?.inputHash!==digest(current.sessionId,current.eventId,current.text)) throw new UnverifiedTask()
      if(turn.recoveryVersion===3) {
        const route=intentRoute(turn.text,turn.selected)
        // 旧断点不能因新路由获得图片执行权，禁止在新策略不再允许时读取历史来源。
        if(route==='image' || turn.sources?.length && (route!=='task' || !needsTaskHistory(turn.text)))
          throw new UnverifiedTask()
        const history=await Promise.all((turn.sources??[]).map(async ref=>{
          const prior=await verifiedRead(ref.eventId)
          if(prior===undefined) throw Error('暂时无法核实清单来源')
          if(!prior || !isAgentSource(prior) || prior.sessionId!==current.sessionId || prior.eventId!==ref.eventId ||
            prior.eventId===current.eventId || digest(prior.sessionId,prior.eventId,prior.text)!==ref.hash)
            throw new UnverifiedTask()
          return prior.text
        }))
        turn.task=turn.anchor===undefined && route==='task' ? parseTask([...history,turn.text]) : undefined
      }
      if(turn.prior) {
        const prior=await source(marker,turn.prior.eventId).catch(()=>undefined)
        if(prior===undefined) throw Error('暂时无法核实订单来源')
        if(!prior || !isAgentSource(prior) || prior.sessionId!==current.sessionId || prior.eventId!==turn.prior.eventId ||
          digest(prior.sessionId,prior.eventId,prior.text)!==turn.prior.hash || priorTaskData(prior.text)!==turn.taskData)
          throw new UnverifiedTask()
      }
      controller.signal.throwIfAborted()
    }
    try {
      if(!turn.recoveryVersion) return await respond(turn,controller.signal,progress)
      if(turn.recoveryVersion===3) {
        await verifySource()
        if(!await store.transaction(turn.binding,db=>prepareProject(db,turn))) throw new UnverifiedTask()
      }
      turn.verifySource=verifySource
      const lease=turn.lease!
      const needed=turn.recoveryVersion===3 && !turn.refs.length && !turn.sources?.length && !turn.prior &&
        !turn.selected && turn.anchor===undefined && !turn.project && !turn.task && !turn.additional?.length &&
        !turn.aspectRatio && !turn.taskData && turn.omitHistory && turn.source ? missingInputs(turn.text) : undefined
      if(lease.answerInputs) {
        if(!needed || !validInputs(lease.answerInputs,needed)) throw new UnverifiedTask()
        // 已验证的是不可变原消息。数值只从该任务的密文中恢复，不能从相邻对话推测。
        turn.text=withInputs(turn.text,lease.answerInputs)
      } else if(needed && lease.step===1) {
        const events=await store.transaction(turn.binding,db=>waitAtCheckpoint(db,turn,needed,lease.remaining))
        for(const event of events) progress?.(event)
        return pausedChat
      }
      const answer=await respond(turn,controller.signal,progress)
      const final=await recoverReceipt(store,turn.binding,marker,(_id,event)=>verifiedRead(event))
      controller.signal.throwIfAborted()
      if(final?.statusCode!==RecoveryStatus.Completed || final.reply!==answer) throw Error('最终答复尚未核实')
      return answer
    } catch(error) {
      if(error instanceof RunPaused) return pausedChat
      if(error instanceof UnverifiedTask && turn.recoveryVersion) {
        // 暂停或接管后，旧执行者不得更改新进度。待交付时执行权已释放，来源撤销由 recoverReceipt 复核。
        await store.transaction(turn.binding,async db=>{
          const {rows:[row]}=await db.query(`SELECT stage_code FROM app.agent_run WHERE employee_id=$1 AND marker=$2
            AND auth_version=$3 AND execution_id=$4 FOR UPDATE`,
            [turn.binding.employeeId,marker,turn.binding.version,turn.lease!.owner])
          if(row && turn.policy) await recordAgentStep(db,turn.eventKey,turn.lease!.step,'stale')
          if(row?.stage_code===Stage.Ready) await closeRun(db,turn.binding,marker,Stage.Invalidated,turn.lease!.owner)
        })
      }
      throw error
    }
    finally {running.delete(marker)}
  }
  async function tick() {
    const binding=await store.current()
    if(!binding) return
    const row=await store.transaction(binding,db=>claimRun(db,binding))
    if(!row) return
    const {marker,execution_id:owner,memory_revision:revision,step_no:step,event_key:eventKey}=row
    const input=await source(marker).catch(()=>undefined)
    if(input===undefined) return
    let validated=false
    try {
      if(!input || !isAgentSource(input) || eventKey!==digest('chat',input.sessionId,input.eventId)
        || row.input_hash!==digest(input.sessionId,input.eventId,input.text)
        || row.budget_ms<=0 || !Array.isArray(row.progress) || !row.progress.every(isChatProgress)) throw Error()
      const data=context(binding,eventKey,revision,step).open(row.checkpoint)
      if(!isData(data) || data.requiresPrior && !data.prior || (step>1)!==(data.checkpoint!==undefined)) throw Error()
      if(pauseRequested(row.progress) ||
        !!data.control!==row.progress.some(e=>e.kindCode===50 && e.operationCode===420)) throw new UnverifiedTask()
      const lease:AgentLease={marker,inputHash:row.input_hash,owner,revision,step,remaining:row.budget_ms,progress:row.progress,
        checkpoint:data.checkpoint,attempts:data.attempts,focusKey:data.focusKey,
        peopleClause:data.peopleClause,answerInputs:data.answerInputs,amendment:data.control?.amendment,supportsAmendment:data.supportsAmendment}
      const layout=positions(lease)
      if(!layout || layout.pending && (layout.pending.until>Date.now()+30000 || !data.policy || step+layout.pending.failed.length-1>data.policy.maxSteps)) throw new UnverifiedTask()
      if(layout.pending) {
        // 等待时长已从持久预算预扣。若提前接管，给本次倒计时补回尚未等待的部分。
        lease.remaining+=Math.max(0,layout.pending.until-Date.now())
        if(layout.step===1 && data.checkpoint===null) lease.checkpoint=undefined
      }
      const turn:Turn={binding,eventKey,sessionKey:digest('chat',input.sessionId),text:selection(input.text).instruction,
        refs:data.refs,scope:data.scope,omitHistory:true,lease,resumed:true,recoveryVersion:data.recoveryVersion,
        anchor:data.anchor,policy:data.policy,sources:data.sources,source:{sessionId:input.sessionId,sourceMessageId:input.eventId,outputIndex:1}}
      if(data.prior && memoryDirectives(turn.text).discardHistory) throw new UnverifiedTask()
      if(data.prior) {
        const original=await source(marker,data.prior.eventId).catch(()=>undefined)
        if(original===undefined) return
        if(!original || !isAgentSource(original) || original.sessionId!==input.sessionId ||
          original.eventId===input.eventId || original.eventId!==data.prior.eventId ||
          digest(original.sessionId,original.eventId,original.text)!==data.prior.hash) throw new UnverifiedTask()
        turn.taskData=priorTaskData(original.text)
        if(!turn.taskData) throw new UnverifiedTask()
        turn.prior=data.prior
      }
      validated=true
      await run(turn)
    } catch (error) {
      // 数据库连接、锁等待等短暂错误保留断点。新实例再次核验，绝不领取已登记步骤。
      if(validated && !(error instanceof StaleToolReceipt || error instanceof UnverifiedTask)) throw error
      // 只有未登记的新步骤可以直接作废。已登记请求仍由超时核对结转，不能伪造失败。
      await store.transaction(binding,db=>db.query(`UPDATE app.agent_run SET stage_code=80,`+clear+`
        WHERE employee_id=$1 AND marker=$2 AND execution_id=$3 AND stage_code=10`,[binding.employeeId,marker,owner]))
    }
  }
  let busy=false
  const timer=setInterval(()=>{
    if(busy) return
    busy=true
    void tick().catch(()=>console.error('待恢复任务暂未核实')).finally(()=>{busy=false})
  },2000).unref()
  return {run,tick,cancel:(marker:string)=>running.get(marker)?.abort(new UserStopped()),close:()=>clearInterval(timer)}
}
