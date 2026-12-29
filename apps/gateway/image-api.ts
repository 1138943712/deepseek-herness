import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import type {IncomingMessage,ServerResponse} from 'node:http'
import type {PoolClient} from 'pg'
import {AuditAction,AuditOutcome,enumRegistry,Reason} from '../../packages/contracts/enums.ts'
import {imageModel,imagePath,ImageMode,ImageResult,ImageStage,isImageInput,isImageTask,lookupKey,taskIdPattern,taskReply,
  type ImageInput,type ImageTask,type MessageKey} from '../../packages/contracts/image.ts'
import {ImageEngine} from '../../packages/contracts/image-engine.ts'
import {localEdit,solidBackgroundColor} from './image-edit.ts'
import {ImageScope} from '../../packages/contracts/image-scope.ts'
import {parseImageIntent} from '../../packages/contracts/image-intent.ts'
import {readInput} from './memory-api.ts'
import {digest} from './memory-store.ts'
import {inputDigest} from './image-builder.ts'
import {outputFingerprint} from './image-branch.ts'
import {consumed,permitted,readPolicy,type ImagePolicy} from './image-policy.ts'
import {Rejected,type Binding,type Store} from './store.ts'
import { recordCode } from './monitor.ts'
import { imageDecision, imageOrdinal, routedInput, selectImage, type Candidate, type ImageDecision } from './image-intent.ts'
import { imageVersions, ordinalCandidates } from './image-versions.ts'

import {aspectCodes,aspectOf,maxReferences} from '../../packages/contracts/image-options.ts'
import {imageReview,imageUsage} from './image-usage.ts'
import {originalRatio,type Selection} from './image-selection.ts'
import {referencePlan,type ReferencePlan} from './reference-plan.ts'

const projection = 't.task_id AS "taskId", t.stage_code AS "stageCode", t.result_code AS "resultCode",'+
  ' (t.stage_code=30 AND t.next_at IS NOT NULL) AS "isReconciling", t.frozen_at AS "frozenAt",'+
  ' CASE WHEN t.stage_code=40 AND t.next_at IS NULL AND (t.lease_until IS NULL OR t.lease_until<=clock_timestamp())'+
  ' AND NOT (t.execution_mode_code=20 AND t.archive_count>=6 AND t.archive_recovery_count<3 AND t.frozen_at IS NULL'+
  " AND t.created_at>clock_timestamp()-interval '90 minutes' AND a.provider_task_id IS NOT NULL"+
  ' AND (SELECT count(*)=1 AND min(e.provider_task_id)=a.provider_task_id FROM app.image_evidence e'+
  ' WHERE e.employee_id=t.employee_id AND e.attempt_id=a.attempt_id)) THEN true END AS "archivePaused",'+
  ' CASE WHEN a.provider_task_id IS NULL AND NOT EXISTS (SELECT 1 FROM app.image_evidence e'+
  ' WHERE e.employee_id=a.employee_id AND e.attempt_id=a.attempt_id) THEN t.reviewed_at END AS "reviewedAt",'+
  ' t.failure_code AS "failureCode", t.output_asset_id::text AS "assetId", f.public_id AS "publicId",'+
  ' t.created_at AS "createdAt", t.execution_mode_code AS "executionModeCode", t.input_type_code AS "inputTypeCode",'+
  ' CASE WHEN t.engine_code=20 THEN 20 END AS "engineCode", t.progress, COALESCE(a.memory_refs,\'[]\'::jsonb) AS "memoryRefs", t.model_id AS "modelId"'
const source=' FROM app.image_task t LEFT JOIN app.asset f ON (t.employee_id,t.output_asset_id)=(f.employee_id,f.asset_id)'+
  ' LEFT JOIN app.image_attempt a ON (t.employee_id,t.task_id)=(a.employee_id,a.task_id) WHERE t.employee_id=$1 '
const keys=(input:MessageKey)=>[digest('chat',input.sessionId),digest('chat',input.sessionId,input.sourceMessageId)]
const original=' AND t.session_key=$2 AND t.event_key=$3 AND t.output_no=1'

function decode(row:unknown):ImageTask {
  if(!row) throw new Rejected(Reason.NotFound)
  if(typeof row==='object' && 'reviewedAt' in row && row.reviewedAt===null) delete row.reviewedAt
  if(typeof row==='object' && 'archivePaused' in row && row.archivePaused===null) delete row.archivePaused
  if(typeof row==='object' && 'engineCode' in row && row.engineCode===null) delete row.engineCode
  if(!isImageTask(row)) throw new Rejected(Reason.Unavailable)
  return row
}
async function get(db:PoolClient,employee:string,by:string|MessageKey) {
  const result=await db.query('SELECT row_to_json(s) AS task FROM (SELECT '+projection+source+
    (typeof by==='string'?' AND t.task_id=$2':original)+') s',[employee,...typeof by==='string'?[by]:keys(by)])
  return decode(result.rows[0]?.task)
}
async function list(db:PoolClient,employee:string,cursor:string|null) {
  let filter=''
  if(cursor) {
    await get(db,employee,cursor)
    filter=' AND (t.created_at,t.task_id)<(SELECT created_at,task_id FROM app.image_task WHERE employee_id=$1 AND task_id=$2)'
  }
  const result=await db.query('SELECT row_to_json(s) AS task FROM (SELECT '+projection+source+filter+
    ' ORDER BY t.created_at DESC,t.task_id DESC LIMIT 21) s',cursor?[employee,cursor]:[employee])
  const items=result.rows.slice(0,20).map(x=>decode(x.task))
  return {items,nextCursor:result.rows.length>20 ? items[19].taskId:null}
}

/** 工具只返回本地状态文案和已知进度。原单号、成品链接、素材和记忆引用留在网关。 */
function describeForChat(task: ImageTask): {status: string; progress?: number; reason?: string} {
  if(task.engineCode===ImageEngine.Local) {
    if(task.frozenAt) return {status:'本地换背景已冻结',reason:'授权发生变化'}
    if(task.stageCode===ImageStage.Registered) return {status:'本地换背景处理中'}
    if(task.resultCode===ImageResult.Success) return {status:'本地换背景已完成，原尺寸归档，未向生图服务商发单'}
    return {status:'本地换背景失败，未向生图服务商发单',reason:task.failureCode===Reason.UnsupportedImageOptions?
      '无法可靠分离主体，请换用简单纯色或透明底图':'原图、授权或归档状态需要核对'}
  }
  const mode = task.executionModeCode === ImageMode.Live ? '真实生图 · ' : '模拟生图 · '
  if (task.frozenAt) return {status: mode + '已冻结', reason: '授权已变更，不会自动提交'}
  if (task.stageCode === ImageStage.Registered) return {status: mode + '已登记，等待提交'}
  if (task.stageCode === ImageStage.Submitting) return {status: mode + '正在提交'}
  if (task.stageCode === ImageStage.Checking) {
    if (task.resultCode === ImageResult.Unknown) {
      if (task.reviewedAt) return {status: mode + '结果未知', reason: '已核对，未查到原单或扣费记录'}
      const status = task.isReconciling ? '正在核对原任务' : '结果待人工核对'
      return {status: mode + status, reason: '结果尚未确认，请勿重复生成'}
    }
    return {status: mode + '生成中', ...(task.progress > 0 ? {progress: task.progress} : {})}
  }
  if (task.stageCode === ImageStage.Archiving) {
    if (task.archivePaused) return {status: mode + '归档暂停', reason: '图片已生成，下载中断，等待补归档'}
    return {status: mode + '成品归档中', reason: '图片已生成，正在保存成品'}
  }
  if (task.resultCode === ImageResult.Success) return {status: mode + '已生成并归档'}
  const failures: Readonly<Record<number, string>> = enumRegistry.reasonCode.labels
  const reason = task.failureCode === null ? undefined : failures[task.failureCode]
  return {status: mode + '失败', reason: reason ?? '原因待核对'}
}

/** 只在已验权的本人事务中查询。详情固定到本轮列表选中的内部任务，不随新图插入改变序号。 */
async function chatTasks(db: PoolClient, who: Binding, sessionKey: string, taskId?: string) {
  const scope = ' AND t.auth_version=$2 AND t.session_key=$3'
  const filter = taskId === undefined ? ' ORDER BY t.created_at DESC,t.task_id DESC LIMIT 2' : ' AND t.task_id=$4'
  const params = [who.employeeId, who.version, sessionKey]
  if (taskId !== undefined) params.push(taskId)
  const result = await db.query<{task: unknown}>(
    'SELECT row_to_json(s) AS task FROM (SELECT ' + projection + source + scope + filter + ') s', params)
  const tasks = result.rows.map(row => decode(row.task))
  const request = randomUUID()
  for (const task of tasks) {
    await db.query('SELECT app.audit($1,$2,$3,$4,NULL)', [request,AuditAction.Reconcile,AuditOutcome.Success,task.taskId])
  }
  if (!tasks.length) {
    const missing = taskId !== undefined
    await db.query('SELECT app.audit($1,$2,$3,NULL,$4)', [request,AuditAction.Reconcile,
      missing ? AuditOutcome.Denied : AuditOutcome.Success, missing ? Reason.NotFound : null])
  }
  return tasks
}

async function recentForChat(db: PoolClient, who: Binding, sessionKey: string) {
  const tasks = await chatTasks(db, who, sessionKey)
  return tasks.map(task => ({
    taskId: task.taskId, simulated: task.executionModeCode === ImageMode.Mock, status: describeForChat(task).status,
    failed: !task.frozenAt && task.stageCode === ImageStage.Finished && task.resultCode === ImageResult.Failed,
  }))
}

async function statusForChat(db: PoolClient, who: Binding, sessionKey: string, taskId: string) {
  if (!taskIdPattern.test(taskId)) return
  const [task] = await chatTasks(db, who, sessionKey, taskId)
  return task ? describeForChat(task) : undefined
}

export async function registerImage(db:PoolClient,who:Binding,input:ImageInput,policy:ImagePolicy,verified:boolean,routed=false) {
  const [entry]=await registerOutputs(db,who,[input],policy,verified,routed)
  return entry
}

interface PreviousOutput { task_id:string; output_no:number; fingerprint:string }

/** 同一原消息只能整体重放。先锁住本人登记，再查整组，禁止单图扩单、批量缩单或补齐残缺记录。 */
async function registerOutputs(db:PoolClient,who:Binding,inputs:ImageInput[],policy:ImagePolicy,verified:boolean,routed:boolean) {
  const [session,event]=keys(inputs[0])
  await db.query('SELECT pg_advisory_xact_lock(746220,$1::int)',[who.employeeId])
  const {rows}=await db.query<PreviousOutput>(`SELECT task_id,output_no,fingerprint FROM app.image_task
    WHERE employee_id=$1 AND session_key=$2 AND event_key=$3 ORDER BY output_no`,[who.employeeId,session,event])
  if(rows.length && (rows.length!==inputs.length || rows.some((item,i)=>item.output_no!==i+1)))
    throw new Rejected(Reason.Conflict)
  const entries=[]
  for(const [index,input] of inputs.entries())
    entries.push(await registerOutput(db,who,input,policy,verified,routed,index+1,rows[index]))
  return entries
}

async function registerOutput(db:PoolClient,who:Binding,input:ImageInput,policy:ImagePolicy,
  verified:boolean,routed:boolean,outputNo:number,prior?:PreviousOutput) {
  const {employeeId:id}=who
  const [session,event]=keys(input)
  const ref=input.referenceAssetIds[0]??null
  if(!isImageInput(input) || !routed && (input.referenceAssetIds.length>1 || (input.aspectRatio??'1:1')!=='1:1'))
    throw new Rejected(Reason.InvalidField)
  const versions:string[]=[]
  for(const assetId of input.referenceAssetIds) {
    const asset=await db.query('SELECT sha256 FROM app.asset WHERE employee_id=$1 AND asset_id=$2',[id,assetId])
    if(!asset.rowCount) throw new Rejected(Reason.NotFound)
    versions.push(asset.rows[0].sha256)
  }
  const version=versions[0]??null
  const edit=routed && policy.mode===ImageMode.Live && policy.selfService ? localEdit(input,versions) : undefined
  const fingerprint=outputFingerprint(edit?.fingerprint??inputDigest(input,versions,routed),outputNo)
  if(prior) {
    if(prior.fingerprint!==fingerprint) throw new Rejected(Reason.Conflict)
    return {task:await get(db,id,prior.task_id),created:false}
  }
  if(!verified || routed && !routedInput(input)) throw new Rejected(Reason.Forbidden)
  if(policy.mode===ImageMode.Live) {
    if(!permitted(id,input,version,policy,routed)) throw new Rejected(Reason.Forbidden)
    if(!policy.selfService && consumed(id)) throw new Rejected(Reason.OverLimit)
    const decision=edit ? 200 : (await db.query(policy.selfService ?
      'SELECT app.check_self_image_quota() AS code':'SELECT app.check_image_quota() AS code')).rows[0]?.code
    if(decision!==200) throw new Rejected(decision===42940?Reason.OverLimit:Reason.LimitUnavailable)
  }
  const task=randomUUID()
  const scope=policy.mode===ImageMode.Live && policy.selfService ? ImageScope.SelfService : null
  await db.query('INSERT INTO app.image_task(employee_id,task_id,auth_version,session_key,event_key,fingerprint,'+
    'model_id,execution_mode_code,input_type_code,request_text,reference_asset_id,reference_sha256,stage_code,request_scope_code,aspect_ratio_code,engine_code,output_no) '+
    'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,10,$13,$14,$15,$16)',
    [id,task,who.version,session,event,fingerprint,imageModel,policy.mode,input.inputTypeCode,input.instruction,ref,version,scope,
      aspectCodes[input.aspectRatio??'1:1'],edit?ImageEngine.Local:ImageEngine.Provider,outputNo])
  for(let n=1;n<versions.length;n++) await db.query(
    'INSERT INTO app.image_reference(employee_id,task_id,position_no,asset_id,sha256) VALUES($1,$2,$3,$4,$5)',
    [id,task,n+1,input.referenceAssetIds[n],versions[n]])
  if(routed && scope===ImageScope.SelfService) await db.query(
    'INSERT INTO app.image_quality(employee_id,task_id,criteria) VALUES($1,$2,$3)',[id,task,input.instruction])
  return {task:await get(db,id,task),created:true}
}

const hints:Record<number,string>={
  40001:'请核对生图参数',40030:'当前模型不支持该组合',40101:'请重新登录',40301:'没有生图或素材外发权限',
  40401:'找不到该内容',40901:'同一原消息已有其他参数的任务',42940:'额度不足',50340:'暂时无法核算额度',
}

/** POST 仅在与插件独享的 Unix 连接接受。浏览器只能查询，不接受员工、模型或任意提示词。 */
export function imageApi(store:Store,wake:()=>void) {
  async function candidates(db:PoolClient,who:Binding,sessionKey:string,text='') {
    const ordinal = imageOrdinal(text)
    if (ordinal) return ordinalCandidates(db,who,sessionKey,ordinal)
    const result=await db.query<Candidate>(`SELECT t.output_asset_id::text AS "assetId",f.sha256,t.execution_mode_code AS mode,t.event_key AS "eventKey"
      FROM app.image_task t LEFT JOIN app.asset f ON (t.employee_id,t.output_asset_id)=(f.employee_id,f.asset_id)
      WHERE t.employee_id=$1 AND t.auth_version=$2 AND t.session_key=$3
      ORDER BY t.created_at DESC,t.output_no DESC,t.task_id DESC LIMIT 2`,[who.employeeId,who.version,sessionKey])
    // 一条消息有多张作品时，不把“再浅一点”等模糊续改默认绑定到其中一张。
    if(result.rows[1] && result.rows[0].eventKey===result.rows[1].eventKey)
      return result.rows.map(({eventKey,...candidate})=>candidate)
    return result.rows
  }

  /** 一批只授权一次，所有引用、画幅和逐图审计在本人事务内校验。失败时整组回滚，提交后才唤醒。 */
  async function submitGroup(who:Binding,signal:AbortSignal,
    build:(db:PoolClient,policy:ImagePolicy)=>Promise<ImageInput[]|string>) {
    const request=randomUUID()
    try {
      signal.throwIfAborted()
      const result=await store.transaction(who,async db=>{
        const policy=readPolicy()
        if(policy.mode===ImageMode.Live && !policy.selfService) throw new Rejected(Reason.Forbidden)
        const inputs=await build(db,policy)
        if(typeof inputs==='string') return inputs
        if(!inputs.length || inputs.length>5) throw new Rejected(Reason.InvalidField)
        signal.throwIfAborted()
        const entries=await registerOutputs(db,who,inputs,policy,true,true)
        for(const {task} of entries)
          await db.query('SELECT app.audit($1,$2,10,$3,NULL)',[request,AuditAction.ImageSubmit,task.taskId])
        signal.throwIfAborted()
        return entries
      })
      if(typeof result==='string') return result
      if(result[0].created) wake()
      return result.map(({task})=>taskReply(task)).join('\n\n')
    } catch(e) {
      const code=e instanceof Rejected?e.code:Reason.Unavailable
      await store.audit(who,request,AuditAction.ImageSubmit,AuditOutcome.Denied,code).catch(()=>console.error('生图审计失败',request))
      signal.throwIfAborted()
      return hints[code]??'暂时无法核实，请查原单'
    }
  }

  /** 本轮明确选中优先。隐式来源只能用本会话的快照，登记前再次定位，拒绝中途插入的新图。 */
  async function references(db:PoolClient,who:Binding,policy:ImagePolicy,source:MessageKey,text:string,
    snapshot:Candidate[],selected:string|undefined,activeEvent:string|undefined,options:Selection) {
    if(options.selected!==undefined && options.selected!==selected || !selected && options.additional?.length)
      throw new Rejected(Reason.InvalidField)
    if(selected) {
      if(imageOrdinal(text)) return '请只指定一种来源，使用所选参考图或会话中的图片序号。'
      const ids=[selected,...options.additional??[]]
      if(ids.length>maxReferences || new Set(ids).size!==ids.length) throw new Rejected(Reason.InvalidField)
      return ids
    }
    const target=selectImage(text,snapshot,activeEvent)
    if(typeof target==='string') return target
    if(!target.assetId || !target.sha256) throw new Rejected(Reason.NotFound)
    const [session,event]=keys(source)
    const changed='当前会话的图片状态已变化，请指定要修改的图片。'
    if(target.mode!==policy.mode) return changed
    await db.query('SELECT pg_advisory_xact_lock(746220,$1::int)',[who.employeeId])
    const current=await candidates(db,who,session,text)
    if(!isDeepStrictEqual(current,snapshot)) {
      // 同一原消息的并发重放也会改变候选列表。只允许查回已绑定这一来源的原组，仍逐张复核指纹。
      const prior=await db.query('SELECT 1 FROM app.image_task WHERE employee_id=$1 AND auth_version=$2 '+
        'AND session_key=$3 AND event_key=$4 AND output_no=1 AND reference_asset_id=$5 AND reference_sha256=$6',
        [who.employeeId,who.version,session,event,target.assetId,target.sha256])
      if(!prior.rowCount) return changed
    }
    return [target.assetId]
  }

  /** 分商品时各自继承主参考的画幅。纯换底不允许改变原尺寸，也不退回付费生成。 */
  async function applyAspect(db:PoolClient,who:Binding,policy:ImagePolicy,input:ImageInput) {
    if(!isImageInput(input)) throw new Rejected(Reason.InvalidField)
    const solid=policy.mode===ImageMode.Live && policy.selfService && solidBackgroundColor(input.instruction)
    if(solid && input.referenceAssetIds.length!==1) return '只换背景颜色时，请选一张底图。'
    if(!input.referenceAssetIds.length || !solid && input.aspectRatio) return
    const {rows:[origin]}=await db.query('SELECT f.width,f.height,t.aspect_ratio_code FROM app.asset f '+
      'LEFT JOIN app.image_task t ON (f.employee_id,f.asset_id)=(t.employee_id,t.output_asset_id) '+
      'WHERE f.employee_id=$1 AND f.asset_id=$2',[who.employeeId,input.referenceAssetIds[0]])
    if(!origin) throw new Rejected(Reason.NotFound)
    if(solid && input.aspectRatio) {
      const [w,h]=input.aspectRatio.split(':').map(Number)
      if(Math.abs(origin.width*h/(origin.height*w)-1)>.02) return '换底会保留原图尺寸，请取消指定画幅后再试。'
    }
    input.aspectRatio??=origin.aspect_ratio_code ? aspectOf(origin.aspect_ratio_code) : originalRatio(origin.width,origin.height)
  }

  // 只接收内部已核实的当轮身份和原消息。模型无权提交素材编号、员工或执行模式。
  function fromChat(who:Binding,source:MessageKey,text:string,decision:ImageDecision,
    snapshot:Candidate[],signal:AbortSignal,selected?:string,activeEvent?:string,options:Selection={}) {
    return submitGroup(who,signal,async(db,policy)=>{
      if(!selected && (options.selected!==undefined || options.additional?.length)) throw new Rejected(Reason.InvalidField)
      const ids=selected || decision.action==='edit' ?
        await references(db,who,policy,source,text,snapshot,selected,activeEvent,options) : []
      if(typeof ids==='string') return ids
      // 意图识别可能只摘出主体。保留本轮完整约束，避免丢失画风、布局和禁止项。
      const input:ImageInput={...source,instruction:text.trim(),inputTypeCode:ids.length?20:10,
        referenceAssetIds:ids,aspectRatio:options.aspectRatio}
      return await applyAspect(db,who,policy,input) ?? [input]
    })
  }

  /** 只供已核实本人本轮原话的内部文生图工具。 */
  function fromBatch(who:Binding,source:MessageKey,prompts:string[],signal:AbortSignal,options:Selection={}) {
    return submitGroup(who,signal,async()=>{
      if(source.outputIndex!==1 || options.selected!==undefined || options.additional?.length ||
        !Array.isArray(prompts) || prompts.length<2 || prompts.length>5) throw new Rejected(Reason.InvalidField)
      return Array.from(prompts,instruction=>{
        if(typeof instruction!=='string' || !imageDecision({action:'create',description:instruction},instruction))
          throw new Rejected(Reason.InvalidField)
        return {...source,instruction,inputTypeCode:10 as const,referenceAssetIds:[],aspectRatio:options.aspectRatio}
      })
    })
  }

  /** 只从本轮原话重建计划。模型不能指定张数、替换某个分支、引入其他来源或将缺图降级为文生图。 */
  function fromReference(who:Binding,source:MessageKey,text:string,plan:ReferencePlan,
    snapshot:Candidate[],signal:AbortSignal,selected?:string,activeEvent?:string,options:Selection={}) {
    return submitGroup(who,signal,async(db,policy)=>{
      const count=selected ? 1+(options.additional?.length??0) : 0
      const verified=referencePlan(text,count)
      if(!verified || verified==='clarify' || !isDeepStrictEqual(verified,plan)) throw new Rejected(Reason.InvalidField)
      const ids=await references(db,who,policy,source,text,snapshot,selected,activeEvent,options)
      if(typeof ids==='string') return ids
      const inputs:ImageInput[]=[]
      for(const {prompt,indexes} of verified.items) {
        if(!imageDecision({action:'edit',description:prompt},prompt)) throw new Rejected(Reason.InvalidField)
        const input:ImageInput={...source,instruction:prompt,inputTypeCode:20,aspectRatio:options.aspectRatio,
          referenceAssetIds:indexes.map(index=>ids[index])}
        const error=await applyAspect(db,who,policy,input)
        if(error) return error
        inputs.push(input)
      }
      if(new Set(inputs.flatMap(input=>input.referenceAssetIds)).size!==ids.length) throw new Rejected(Reason.InvalidField)
      return inputs
    })
  }
  const proofs=new Map<string,number>()
  const proof=(who:Binding,input:ImageInput)=>digest(who.employeeId,String(who.version),...keys(input),inputDigest(input,null))
  function authorize(who:Binding,sessionId:string,eventId:string,text:string) {
    const intent=parseImageIntent(text)
    if(!intent) return
    for(const [key,expiry] of proofs) if(expiry<=Date.now()) proofs.delete(key)
    proofs.set(proof(who,{...intent,sessionId,sourceMessageId:eventId,outputIndex:1,
      inputTypeCode:intent.referenceAssetIds.length?20:10}),Date.now()+60000)
  }
  async function handle(req:IncomingMessage,res:ServerResponse,url:URL,binding?:Binding) {
    const request=randomUUID()
    res.setHeader('X-Request-Id',request)
    res.setHeader('Cache-Control','private, no-store')
    const send=(status:number,data:unknown,message:string,code=200)=>{
      recordCode(res, code)
      return res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
        .end(JSON.stringify({code,data,message}))
    }
    const write=req.method==='POST'
    const action=write?AuditAction.ImageSubmit:AuditAction.Reconcile
    const who=binding??await store.current()
    try {
      if(!who) throw new Rejected()
      const {pathname,searchParams:q}=url
      if(write) {
        if(binding || pathname!==imagePath || q.size) throw new Rejected(Reason.Forbidden)
        const input=await readInput(req)
        if(!isImageInput(input) || input.referenceAssetIds.length>1 || input.aspectRatio) throw new Rejected(Reason.InvalidField)
        const key=proof(who,input)
        const result=await store.transaction(who,async db=>{
          const entry=await registerImage(db,who,input,readPolicy(),(proofs.get(key)??0)>Date.now())
          await db.query('SELECT app.audit($1,$2,10,$3,NULL)',[request,action,entry.task.taskId])
          return entry
        })
        proofs.delete(key)
        send(result.created?202:200,result.task,result.created?'生图任务已登记':'已找到原任务')
        if(result.created) wake()
        return
      }
      if(req.method!=='GET') throw new Rejected(Reason.InvalidField)
      const data=await store.transaction(who,async db=>{
        const id=who.employeeId
        if(pathname===imagePath+'/mode' && !q.size) return {executionModeCode:readPolicy().mode}
        if(pathname===imagePath && (q.size===0 || q.size===1 && taskIdPattern.test(q.get('cursor')??'')))
          return list(db,id,q.get('cursor'))
        if(pathname===imagePath+'/usage' && q.size===1) {
          const data=await imageUsage(db,id,q.get('periodCode'))
          await db.query('SELECT app.audit($1,$2,10,NULL,NULL)',[request,action])
          return data
        }
        if(pathname.endsWith('/review') && !q.size) {
          const taskId=pathname.slice(imagePath.length+1,-'/review'.length)
          if(!taskIdPattern.test(taskId)) throw new Rejected(Reason.InvalidField)
          const review=await imageReview(db,id,taskId)
          await db.query('SELECT app.audit($1,$2,10,$3,NULL)',[request,action,taskId])
          return review
        }
        if (pathname.endsWith('/versions')) {
          const taskId = pathname.slice(imagePath.length+1,-'/versions'.length)
          const cursor = q.get('cursor')
          if (!taskIdPattern.test(taskId) || q.size && (q.size !== 1 || !cursor || !taskIdPattern.test(cursor)))
            throw new Rejected(Reason.InvalidField)
          const page = await imageVersions(db,id,taskId,cursor)
          await db.query('SELECT app.audit($1,$2,$3,$4,NULL)',[request,action,AuditOutcome.Success,taskId])
          return page
        }
        const key=pathname===imagePath+'/lookup'?lookupKey(q):pathname.slice(imagePath.length+1)
        if(!key || typeof key==='string' && (q.size||!taskIdPattern.test(key))) throw new Rejected(Reason.InvalidField)
        const task=await get(db,id,key)
        await db.query('SELECT app.audit($1,$2,10,$3,NULL)',[request,action,task.taskId])
        return task
      })
      send(200,data,'查询成功')
    } catch(e) {
      req.resume()
      const code=e instanceof Rejected?e.code:Reason.Unavailable
      if(who) await store.audit(who,request,action,AuditOutcome.Denied,code).catch(()=>console.error('生图审计失败',request))
      send(Math.floor(code/100),null,hints[code]??'暂时无法核实，请查原单',code)
    }
  }
  return {authorize,handle,candidates,fromChat,fromBatch,fromReference,recentForChat,statusForChat}
}
export type ImageApi=ReturnType<typeof imageApi>
