import {ImageEngine} from '../../packages/contracts/image-engine.ts'
import {localEdit} from './image-edit.ts'
import {replaceSolidBackground} from './image-fidelity.ts'
import {qualityNext} from './image-quality.ts'
import {aspectOf} from '../../packages/contracts/image-options.ts'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import type {PoolClient} from 'pg'
import {ImageMode, type ImageInput, type ImageRequest} from '../../packages/contracts/image.ts'
import {ImageScope} from '../../packages/contracts/image-scope.ts'
import {Reason} from '../../packages/contracts/enums.ts'
import {MemoryKind} from '../../packages/contracts/memory-codes.ts'
import {createGrsai,isGrsaiNode,type GrsaiReceipt} from './grsai.ts'
import {downloadImage} from './image-download.ts'
import {archive,existingImage,type ResultFile} from './image-archive.ts'
import {account,assetContext,consumed,node,permitted,readPolicy,seal,sealSelf,type ImagePolicy} from './image-policy.ts'
import {buildImage,describeReference,imageScope,inputDigest,refineImage,sha256,type ImagePlan} from './image-builder.ts'
import {readDeepSeek} from './deepseek.ts'
import {imagePromptVersion,optimizePrompt,type Refinement} from './deepseek-image.ts'
import {analyzeImage,visionTemplateVersion,type Observation} from './deepseek-vision.ts'
import {blockedChat,chatModel} from './deepseek-chat.ts'
import {registerUsage,settleUsage} from './chat-service.ts'
import {claim,claimImages,complete,endFailure,evidence,identity,imageConcurrency,owns,resolveOrder,schedule,useCredits,type Job} from './image-jobs.ts'
import {imageUsageKey,outputFingerprint} from './image-branch.ts'
import {Send,fanOut} from './send.ts'
import {find,image} from './assets.ts'
import {memoryStore} from './memory-store.ts'
import {Rejected,type Store} from './store.ts'
import { imageProvider, measureModel } from './monitor-model.ts'

interface Provider {
  submit(input:ImageRequest):Promise<GrsaiReceipt>
  query(id:string):Promise<GrsaiReceipt>
  download(url:string):Promise<ResultFile>
}
interface Options {
  root:string; policy:()=>ImagePolicy; mock:Provider; chatKey?:string
  /** 只用于无外网模拟演练，数据库额外校验执行模式。 */
  immediateMockRecovery?:boolean
  optimize?:typeof optimizePrompt; analyze?:typeof analyzeImage
}
const stub:Provider={
  async submit(input) {
    const id='mock-'+(input.reference?'ref-':'text-')+randomUUID()
    return {status:'running',id,progress:0,credits:null,cost:null,url:null}
  },
  async query(id) {
    return {status:'succeeded',id,progress:100,credits:null,cost:null,url:id}
  },
  async download(id) {
    const width=512,height=512
    const background=id.startsWith('mock-ref-')?'#f7ecd2':'#d8e4e8'
    const bytes=await sharp({create:{width,height,channels:3,background}}).png().toBuffer()
    return {width,height,bytes,sha256:sha256(bytes)}
  },
}
const defaults:Options={root:'/opt/private-assets',policy:readPolicy,mock:stub,chatKey:readDeepSeek().chat}
const limitMs=90*60*1000
const backoff=(n:number)=>Math.min(18,2**Math.min(n,5))+Math.random()
function provider(job:Job,options:Options,originalNode?:string) {
  if(job.execution_mode_code===ImageMode.Mock) return {service:options.mock,owner:'mock',host:'offline'}
  const policy=options.policy()
  const host=originalNode ?? policy.node ?? node
  if(!policy.key || !isGrsaiNode(host)) throw new Rejected(Reason.LimitUnavailable)
  return {service:{...createGrsai(policy.key,host),download:downloadImage},owner:account(policy.key),host}
}
type Extra={asset_id:string;sha256:string;position_no:number}
function reconstruct(job:Job,extras:Extra[]) {
  if(extras.some((item,n)=>item.position_no!==n+2)) throw new Rejected(Reason.InvalidAsset)
  const versions=job.reference_sha256?[job.reference_sha256,...extras.map(row=>row.sha256)]:[]
  const input:ImageInput={sessionId:job.session_key,sourceMessageId:job.event_key,instruction:job.request_text??'',
    outputIndex:1,inputTypeCode:job.input_type_code,aspectRatio:aspectOf(job.aspect_ratio_code??10),
    referenceAssetIds:job.reference_asset_id?[job.reference_asset_id,...extras.map(row=>row.asset_id)]:[]}
  if(job.engine_code===ImageEngine.Local) {
    const edit=localEdit(input,versions)
    if(!edit || outputFingerprint(edit.fingerprint,job.output_no)!==job.fingerprint) throw new Rejected(Reason.Conflict)
    return {input,routed:true,rgb:edit.rgb}
  }
  const routed=outputFingerprint(inputDigest(input,versions,true),job.output_no)===job.fingerprint
  if(!routed && (job.output_no!==1 || inputDigest(input,versions)!==job.fingerprint)) throw new Rejected(Reason.Conflict)
  return {input,routed}
}

// 本地任务没有外发或计费步骤。中断后重新核验原图并复算文件，只接管完全一致的落盘结果。
async function applyLocal(store:Store,job:Job,options:Options) {
  const employeeId=job.employee_id
  const binding={employeeId,version:job.auth_version}
  try {
    const {input,rgb}=reconstruct(job,[])
    const allowed=()=>{
      const policy=options.policy()
      return job.stage_code===10 && job.execution_mode_code===ImageMode.Live &&
        job.request_scope_code===ImageScope.SelfService && policy.selfService &&
        permitted(employeeId,input,job.reference_sha256,policy,true)
    }
    if(!rgb || !allowed() || !job.reference_asset_id) throw new Rejected(Reason.Forbidden)
    const source=await store.transaction(binding,async db=>{
      if(!await owns(db,job)) return
      return find(db,employeeId,'asset_id',input.referenceAssetIds[0])
    })
    if(!source) return
    if(source.sha256!==job.reference_sha256) throw new Rejected(Reason.InvalidAsset)
    const bytes=await replaceSolidBackground(await image(options.root,source,'download'),rgb)
    if(!bytes) throw new Rejected(Reason.UnsupportedImageOptions)
    const file={width:source.width,height:source.height,sha256:sha256(bytes),bytes}
    const output=await store.transaction(binding,async db=>{
      if(!await owns(db,job)) return
      if(!allowed()) throw new Rejected(Reason.Forbidden)
      const saved=await existingImage(options.root,job.task_id)
      if(saved && saved.sha256!==file.sha256) throw new Rejected(Reason.InvalidAsset)
      return saved??await archive(options.root,job.task_id,file)
    })
    if(output) await complete(store,job,output)
  } catch(error) {
    const reason=error instanceof Rejected?error.code:Reason.Unavailable
    await store.transaction(binding,db=>endFailure(db,job,reason))
  }
}

async function prepare(store:Store,job:Job,options:Options) {
  const id=job.employee_id
  const binding={employeeId:id,version:job.auth_version}
  const extras=job.reference_asset_id ? await store.transaction(binding,async db=>(await db.query<Extra>(
    'SELECT asset_id::text,sha256,position_no FROM app.image_reference WHERE employee_id=$1 AND task_id=$2 ORDER BY position_no',
    [id,job.task_id])).rows) : []
  const {input,routed}=reconstruct(job,extras)
  const references:Buffer[]=[]
  for(const [index,ref] of input.referenceAssetIds.entries()) {
    const asset=await store.transaction(binding,db=>find(db,id,'asset_id',ref))
    const version=index ? extras[index-1].sha256 : job.reference_sha256
    if(asset.sha256!==version || !routed && asset.byteSize>2*1024*1024) throw new Rejected(Reason.InvalidAsset)
    references.push(await image(options.root,asset,'download'))
  }
  const bytes=references[0]
  const policy=options.policy()
  const channel=provider(job,options)
  const live=job.execution_mode_code===ImageMode.Live
  const selfService=job.request_scope_code===ImageScope.SelfService
  if(live && (selfService!==!!policy.selfService || !policy.key || channel.owner!==account(policy.key) ||
    !permitted(id,input,job.reference_sha256,policy,routed))) throw new Rejected(Reason.Forbidden)
  if(live && !selfService && consumed(id)) throw new Rejected(Reason.OverLimit)
  const context=assetContext(id,job.reference_sha256,policy)
  const scope=imageScope(input.instruction,context,routed?input.referenceAssetIds[0]:undefined)
  const attempt=randomUUID()
  const event={sessionKey:job.session_key,eventKey:job.event_key}
  const key=options.chatKey
  if(selfService && !key) throw new Rejected(Reason.Unavailable)
  let preview:ImagePlan|undefined
  let observation:string|undefined
  const construct=async (db:PoolClient,track:boolean)=>{
    const memory=memoryStore(db,id,job.execution_id)
    await memory.lock()
    if(!await owns(db,job)) return
    const rules=await memory.recall(event,input.instruction,scope,true,track)
    const current=buildImage(input,rules,extras.length?references:bytes,context,routed)
    if(preview && (preview.digest!==current.digest || JSON.stringify(preview.refs)!==JSON.stringify(current.refs)))
      throw new Rejected(Reason.StaleVersion)
    return current
  }
  let refinement:Refinement|undefined
  if(key && (!live || selfService)) {
    // 识图和扩写各自先登记用量，再执行一次。续步前重新核对账号、租约及采用的记忆。
    const prepareStep=(operation:'vision'|'optimize')=>store.transaction(binding,async db=>{
      const current=await construct(db,false)
      if(!current) return
      if(blockedChat(JSON.stringify(current.brief),key)) throw new Rejected(Reason.Unavailable)
      preview=current
      const vision=operation==='vision'
      const eventKey=imageUsageKey(vision?'image-vision':'image-prompt',job.event_key,job.output_no)
      if(!vision && current.brief.preserve) return {current,eventKey}
      const version=vision?visionTemplateVersion:imagePromptVersion
      if(!await memoryStore(db,id,job.execution_id).claim({...event,eventKey}) || !await registerUsage(db,id,eventKey,version))
        throw new Rejected(Reason.Conflict)
      return {current,eventKey}
    })
    if(bytes && scope.image) {
      const step=await prepareStep('vision')
      if(!step) return
      const usage:Observation=await measureModel(chatModel,'vision',false,
        ()=> (options.analyze??analyzeImage)(key,bytes,undefined,fetch,undefined,references.slice(1)),value=>!!value.description)
        .catch(()=>({inputTokens:null,outputTokens:null}))
      await store.transaction(binding,db=>settleUsage(db,id,step.eventKey,usage,!!usage.description))
      if(!usage.description) throw new Rejected(Reason.Unavailable)
      observation=usage.description
    }
    const step=await prepareStep('optimize')
    if(!step) return
    if(!step.current.brief.preserve) {
      const base=observation?describeReference(step.current,observation):step.current
      refinement=await measureModel(chatModel,'optimize',false,
        ()=> (options.optimize??optimizePrompt)(key,base),value=>value.detail!==undefined)
        .catch(()=>({inputTokens:null,outputTokens:null}))
      const usage=refinement
      await store.transaction(binding,db=>settleUsage(db,id,step.eventKey,usage,usage.detail!==undefined))
      if(refinement.detail===undefined) throw new Rejected(Reason.Unavailable)
    }
  }
  return store.transaction(binding,async db=>{
    const current=await construct(db,true)
    if(!current) return
    const base=observation?describeReference(current,observation):current
    const plan=refinement?.detail ? refineImage(base,refinement.detail) : base
    if(live && !selfService && !plan.request.prompt.includes(id==='101'?'浅灰背景':'暖白背景')) throw new Rejected(Reason.StaleVersion)
    const decision=await db.query('SELECT app.reserve_image($1,$2,$3,$4,$5,$6,$7::jsonb,$8::integer) AS code',
      [job.task_id,job.execution_id,attempt,channel.owner,channel.host,plan.digest,JSON.stringify(plan.refs),plan.templateVersion])
    const code=decision.rows[0]?.code
    if(code!==200) {
      await endFailure(db,job,code===42940?Reason.OverLimit:Reason.LimitUnavailable)
      return
    }
    return {channel,attempt,plan,live,selfService}
  })
}

async function submit(store:Store,job:Job,options:Options) {
  const ready=await prepare(store,job,options).catch(async e=>{
    await store.reconcile(db=>endFailure(db,job,e instanceof Rejected?e.code:Reason.Unavailable))
  })
  if(!ready) return
  const {channel,attempt,plan,live,selfService}=ready
  // 此点之后即使没有收到回执，接管者也永远不能再次进入 submit。
  if(live) {
    try {
      if(selfService) await sealSelf(job.task_id,job.event_key,attempt,plan.digest)
      else await seal(job.employee_id,job.task_id,job.event_key,attempt,plan.digest)
      const check=options.policy()
      if(check.mode!==ImageMode.Live||!!check.selfService!==selfService||!check.key||
        account(check.key)!==channel.owner||(check.node??node)!==channel.host) throw new Error()
    } catch {
      await store.reconcile(db=>endFailure(db,job,Reason.LimitUnavailable))
      return
    }
  }
  const held=await store.reconcile(async(db,who,active)=>{
    if(!await owns(db,job)) return false
    if(!active || who.version!==job.auth_version || who.employeeId!==job.employee_id) {
      await endFailure(db,job,Reason.Forbidden)
      return false
    }
    return true
  })
  if(!held) return
  const receipt=await measureModel(imageProvider(job.execution_mode_code),'submit',false,
    ()=>channel.service.submit(plan.request), value=>!!value.id && value.status!=='unknown').catch(()=>undefined)
  if(receipt?.status==='not-sent') {
    await store.reconcile(db=>endFailure(db,job,Reason.Unavailable))
    return
  }
  if(receipt?.id) await evidence(store,job,attempt,receipt.id)
  await associate(store,job,channel,receipt)
}

async function associate(store:Store,job:Job,channel:ReturnType<typeof provider>,receipt?:GrsaiReceipt) {
  const id=await resolveOrder(store,job,channel.owner,channel.host)
  if(!id) return
  await store.reconcile(async db=>{
    if(!await owns(db,job)) return
    if(receipt?.id===id) {
      await useCredits(db,job,receipt.credits)
      if(receipt.status==='failed'||receipt.status==='violation') return endFailure(db,job,Reason.UnsupportedImageOptions)
    }
    await schedule(db,job,30,receipt?.status==='unknown',0,receipt?.progress??0)
  })
}

async function recover(store:Store,job:Job,options:Options,manual=false) {
  let channel:ReturnType<typeof provider>
  try {
    // 新配置只作用于新单。查单和补归档始终绑定首次登记的节点。
    const original=job.execution_mode_code===ImageMode.Live ? await store.reconcile(async db=>{
      const result=await db.query<{node_ref:string}>('SELECT node_ref FROM app.image_attempt WHERE employee_id=$1 AND task_id=$2',
        [job.employee_id,job.task_id])
      const host=result.rows[0]?.node_ref
      if(!isGrsaiNode(host)) throw new Rejected(Reason.Unavailable)
      return host
    }) : undefined
    channel=provider(job,options,original)
  } catch {
    await store.reconcile(db=>schedule(db,job,job.stage_code===40?40:30,job.stage_code!==40,null,job.progress))
    return
  }
  if(job.stage_code===20) return associate(store,job,channel)
  const id=await resolveOrder(store,job,channel.owner,channel.host)
  if(!id) return
  const queryStage=job.stage_code===30
  const model=imageProvider(job.execution_mode_code)
  const expired=Date.now()-job.created_at.getTime()>limitMs
  const more=!expired && (queryStage?job.poll_count<360:manual||job.archive_count<6)
  const retry=()=>store.reconcile(db=>schedule(db,job,queryStage?30:40,queryStage,
    more&&!manual?backoff(queryStage?job.poll_count+1:job.archive_count+1):null,job.progress))
  if(!more) return retry()
  try {
    if(!queryStage) {
      const existing=await existingImage(options.root,job.task_id)
      if(existing) return await measureModel(model,'archive',true,()=>complete(store,job,existing),()=>true)
    }
    const mine=await store.reconcile(async db=>{
      if(!await owns(db,job)) return false
      const column=queryStage?'poll_count':'archive_count'
      await db.query('UPDATE app.image_task SET '+column+'='+column+'+1 WHERE employee_id=$1 AND task_id=$2 AND execution_id=$3',identity(job))
      return true
    })
    if(!mine) return
    const result=await measureModel(model,'query',!queryStage || job.poll_count>0,
      ()=>channel.service.query(id),value=>value.id===id && value.status!=='unknown')
    if(result.id!==id) return await retry()
    const download=await store.reconcile(async db=>{
      if(!await owns(db,job)) return false
      await useCredits(db,job,result.credits)
      if(queryStage && (result.status==='failed'||result.status==='violation')) {
        await endFailure(db,job,Reason.UnsupportedImageOptions)
        return false
      }
      if(result.status==='succeeded' && result.url) {
        if(queryStage) await db.query(`UPDATE app.image_task SET stage_code=40,result_code=NULL,
          archive_count=archive_count+1,progress=99 WHERE employee_id=$1 AND task_id=$2 AND execution_id=$3`,identity(job))
        return true
      }
      await schedule(db,job,queryStage?30:40,queryStage&&result.status!=='running',
        manual?null:backoff(queryStage?job.poll_count:job.archive_count),result.progress??job.progress)
      return false
    })
    const url=result.url
    if(!download||!url) return
    job.stage_code=40
    const file=await measureModel(model,'download',!queryStage,()=>channel.service.download(url),()=>true)
    await measureModel(model,'archive',!queryStage,async()=>{
      const asset=await store.reconcile(async db=>{
        if(!await owns(db,job)) return
        return archive(options.root,job.task_id,file)
      })
      if(asset) await complete(store,job,asset)
      return !!asset
    },saved=>saved)
  } catch {
    if(job.stage_code===40) {
      await store.reconcile(db=>schedule(db,job,40,false,manual||job.archive_count>=5?null:backoff(job.archive_count+1),99))
    } else await retry()
  }
}
/** 明确修复下载条件后，运维只能对已暂停的原单补一次归档。只走查询和下载，不重置计数。 */
export async function resumeArchive(store:Store,taskId:string,options:Options=defaults) {
  const job=await store.reconcile(async(db,who)=>{
    const result=await db.query<Job>(`UPDATE app.image_task SET execution_id=$3,
      lease_until=clock_timestamp()+interval '90 seconds'
      WHERE employee_id=$1 AND task_id=$2 AND stage_code=40 AND next_at IS NULL
        AND created_at>clock_timestamp()-interval '90 minutes'
        AND (lease_until IS NULL OR lease_until<=clock_timestamp()) RETURNING *`,
    [who.employeeId,taskId,randomUUID()])
    return result.rows[0]
  })
  if(!job || job.stage_code!==40) return false
  await recover(store,job,options,true)
  return true
}
async function runClaimed(store:Store,job:Job,options:Options) {
  if(job.engine_code===ImageEngine.Local) await applyLocal(store,job,options)
  else if(job.stage_code===10) await submit(store,job,options)
  else await recover(store,job,options,job.recovery)
}
export async function runNext(store:Store,options:Options=defaults) {
  const job=await claim(store,options.immediateMockRecovery)
  if(!job) return false
  await runClaimed(store,job,options)
  return true
}
function report(error:unknown) {
  const code=typeof error==='object' && error && 'code' in error?String(error.code):''
  console.error('生图作业需复核',/^[A-Z0-9]{5}$/.test(code)?code:'内部异常')
}

/** 领取后不持锁。分支独立提交或核对，未确认的请求只等原租约接管，绝不在扇出层重试。 */
export async function runImageBatch(store:Store,options:Options=defaults) {
  const jobs=await claimImages(store,imageConcurrency,options.immediateMockRecovery)
  const results=await fanOut(jobs.map(job=>new Send(job.task_id,job)),{concurrency:imageConcurrency},
    job=>runClaimed(store,job,options))
  for(const result of results) if(result.status==='rejected') report(result.reason)
  return jobs.length
}

export function startImages(store:Store) {
  async function tick() {
    // 数据库空位跨进程生效，不等同组最慢分支才释放其他已完成的名额。
    try { await runImageBatch(store) } catch(error) { report(error) }
  }
  // 成品先交付。慢速质检独立领取，任何异常都不得改写生图状态或重新发单。
  let checking=false
  async function check() {
    if(checking) return
    checking=true
    try { await qualityNext(store,defaults.chatKey,defaults.root) }
    catch { console.error('成品质检状态需核对') }
    finally { checking=false }
  }
  setInterval(()=>void check(),4000).unref()
  setInterval(()=>void tick(),2000).unref()
  return ()=>void tick()
}
