import { connectorQuery } from './connector-intent.ts'
import { plannedReference, referenceHelp } from './reference-agent.ts'
import { noPrevious, projectSelection, revisionRequest } from './project-edit.ts'
import { autoBriefRoute } from './team-route.ts'
import { teamInstruction } from './team-instruction.ts'
import { batchHelp, batchPrompts, intentRoute } from './intent-route.ts'
import { readAgentPolicy } from './agent-settings-runtime.ts'
import {allowedImages} from './image-agent.ts'
import {closeRun,createRun,recoverReceipt,recoveryWorker} from './agent-recovery.ts'
import {isAgentMarker,RunStage} from '../../packages/contracts/agent-recovery.ts'
import {randomUUID,timingSafeEqual} from 'node:crypto'
import {readFileSync,rmSync} from 'node:fs'
import {createServer} from 'node:http'
import {turnTickets} from './turn-tickets.ts'
import type {PoolClient} from 'pg'
import {MemoryStatus as Status} from '../../packages/contracts/memory-codes.ts'
import {isChatProgress,type ChatProgress} from '../../packages/contracts/chat-progress.ts'
import {fields,type Input,type Reference} from '../../packages/contracts/memory.ts'
import {imagePath} from '../../packages/contracts/image.ts'
import {selection} from './image-selection.ts'
import {needsImageDetails,parseImageIntent} from '../../packages/contracts/image-intent.ts'
import {readPolicy} from './image-policy.ts'
import type {ImageApi} from './image-api.ts'
import {analyze,memoryDirectives,type Scope} from '../../packages/contracts/memory-rules.ts'
import type {DeepSeekKeys} from './deepseek.ts'
import {chatService, type Turn, unavailable, localNotice} from './chat-service.ts'
import {changeMemory,readInput} from './memory-api.ts'
import {queueReview,reviews} from './memory-review.ts'
import {digest,memoryStore} from './memory-store.ts'
import type {Binding,Store} from './store.ts'
import { observe, recordCode } from './monitor.ts'

interface Receipt { binding:Binding; notice:string; inspect:boolean; refs:Reference[]; chat?:Turn }
interface Last { scope:Scope; eventKey:string; expires:number }
function ref(x:Reference):Reference {return {memoryId:x.memoryId,versionNo:x.versionNo}}
function identifier(x:unknown):x is string {
  return typeof x==='string' && x.length>0 && x.length<=256 && !/[\p{Cc}]/u.test(x)
}

async function focus(db:PoolClient,employee:string,key:string) {
  const {rows}=await db.query<Reference>(`SELECT memory_id::text AS "memoryId",version_no AS "versionNo"
    FROM app.memory_evidence WHERE employee_id=$1 AND event_key=$2 UNION
    SELECT memory_id::text,version_no FROM app.memory_use WHERE employee_id=$1 AND event_key=$2`,[employee,key])
  return rows.length===1 ? rows[0] : undefined
}

function controller(store:Store,images:ImageApi,keys:DeepSeekKeys) {
  const queue=reviews(store,keys.review)
  const chat=keys.chat ? chatService(store,keys.chat,images) : undefined
  const recovery=chat && recoveryWorker(store,chat.respond)
  const recent=new Map<string,Last>()
  const tickets=turnTickets<Receipt>()
  const timer=setInterval(()=>{
    void chat?.sweep().catch(()=>console.error('过期对话登记暂未核对'))
    tickets.sweep()
    for(const [k,v] of recent) if(v.expires<=Date.now()) recent.delete(k)
  },30000).unref()

  function record(marker:string,input:Input,pureText:boolean,recoveryVersion?:2|3) {
    return tickets.register(marker,()=>prepare(marker,input,pureText,recoveryVersion))
  }
  async function prepare(marker:string,input:Input,pureText:boolean,recoveryVersion?:2|3) {
    const binding=await store.current()
    if(!binding) throw Error('绑定不可用')
    const {text,sessionId,eventId}=input
    const employee=binding.employeeId
    const event={sessionKey:digest('chat',sessionId),eventKey:digest('chat',sessionId,eventId)}
    const recentKey=digest(employee,String(binding.version),event.sessionKey)
    const last=recent.get(recentKey)
    const previous=last && last.expires>Date.now() ? last : undefined
    const choice=selection(text)
    const project=projectSelection(choice.instruction)
    const connector=connectorQuery(choice.instruction)
    const reference=plannedReference({...choice,text:choice.instruction})
    const batch=reference?undefined:batchPrompts(choice.instruction,choice.selected)
    const team=teamInstruction(choice.instruction)!==undefined
    const analysis=analyze(text,team?undefined:previous?.scope)
    const blocked=keys.chat && (choice.error || localNotice(choice.instruction,pureText,keys.chat))
    const direct=pureText && (!!reference || !!batch || !!parseImageIntent(text))
    const selected=pureText && (choice.selected || choice.aspectRatio)
    const items=project!==undefined || connector || team || direct || selected ? [] : analysis.candidates.filter(x=>text.includes(x.excerpt))
    const command=text.trim().replace(/[。！!？?]$/u,'')
    const inspect=/^(?:你记住了什么|查看(?:我的)?记忆|我的记忆)$/u.test(command)
    const manage=/^(?:忘掉这条|删除这条|以后不用这条|停用这条|这条规则是错的|你没照做|你没有照做)(?:记忆)?$/u.test(command)
    await queue.settle()
    const requestId=randomUUID()
    let authorized=false
    const result=await store.transaction(binding,async db=>{
      const memory=memoryStore(db,employee,requestId)
      await memory.lock()
      const ticket:Receipt={binding,notice:'',inspect,refs:[]}
      if(!await memory.claim(event)) {
        ticket.notice='本条消息已处理，不会重复提交。'
        return ticket
      }
      if(blocked) {
        ticket.notice=blocked
      } else if(project!==undefined && (!project || !chat || !pureText || !isAgentMarker({marker}) ||
        recoveryVersion!==3 || selected || direct || reference || batch || intentRoute(choice.instruction)==='image')) {
        ticket.notice='请在当前工作区的项目中心选择版本，单独发送文字续作要求，不附带图片或其他任务。'
      } else if(connector && (!chat || !pureText || !isAgentMarker({marker}) || recoveryVersion!==3 || selected || direct)) {
        ticket.notice='请在当前工作区中单独发送只读文字查询，移除附件和图片指令。'
      } else if(reference && (reference==='clarify' || !pureText || !chat || !isAgentMarker({marker}) || recoveryVersion!==3)) {
        ticket.notice=reference==='clarify'?referenceHelp:'请在当前工作区用「＋ 参考图」选择图片后发送，本次没有提交。'
      } else if(batch && (!batch.length || !pureText || !chat || !isAgentMarker({marker}) || recoveryVersion!==3)) {
        ticket.notice=batch.length?'批量生图需要当前工作区的纯文字对话，本次未提交。':batchHelp
      } else if(team && (!chat || !pureText || recoveryVersion!==3 || !isAgentMarker({marker}) || selected)) {
        ticket.notice='协作仅支持当前工作区的纯文字任务，请清除图片选择或刷新页面。'
      } else if(!chat && direct) {
        // 请求在取得提交权之前才按本人最新有效版本召回，避免模拟对话提前记使用次数。
        if(readPolicy().selfService) ticket.notice='对话模型未启用，本次未提交生图。'
        else authorized=true
      } else if(pureText && !chat && needsImageDetails(text)) {
        ticket.notice='本次未提交生图。请在一条消息里描述一张图的内容，例如“帮我画一只橘猫”。'
      } else if(manage) {
        const target=previous && await focus(db,employee,previous.eventKey)
        const current=target && (await memory.current(target.memoryId)).find(x=>x.versionNo===target.versionNo)
        if(!current || !target) ticket.notice='无法唯一确定这条记忆，请在“记忆”中选择具体条目。'
        else if(command.startsWith('你')) {
          await db.query(`UPDATE app.memory_version SET miss_count=miss_count+1 WHERE employee_id=$1
            AND memory_id=$2 AND version_no=$3`,[employee,target.memoryId,target.versionNo])
          await memory.audit(target.memoryId)
          ticket.notice='已记录一次未遵守偏好，原规则保留。'
        } else {
          const remove=/忘掉|删除/.test(command)
          await changeMemory(db,employee,requestId,remove ? {...target,action:'remove'} :
            {...target,action:'status',statusCode:Status.Disabled})
          ticket.notice=remove ? '已删除这条记忆及其全部版本。':'已停用这条记忆。'
        }
      } else if(inspect) {
        const page=await memory.list({pageSize:20,pageNum:1})
        ticket.refs=page.list.map(ref)
        ticket.notice=page.total ? '完整记录和使用次数可在“记忆”中查看。':'暂无记忆。'
      } else if(items.length) {
        if(queue.enabled) {
          await queueReview(db,binding,event,items)
          ticket.notice='正在整理 '+items.length+' 项记忆，请稍后查看。'
        } else {
          for(const item of items) await memory.learn(event,item)
          ticket.notice='已保存 '+items.length+' 项记忆。'
        }
      } else {
        const policy=memoryDirectives(text)
        const inquiry=!!chat && policy.inquiry
        const limits=chat && recoveryVersion===3 ? await readAgentPolicy(db) : undefined
        const natural=!!(chat && limits && pureText && isAgentMarker({marker}) &&
          !selected && !direct && !items.length && (connector || revisionRequest(choice.instruction) || autoBriefRoute(choice.instruction)))
        ticket.refs=natural || team || direct || selected || inquiry || limits?.memoryEnabled===false ? [] : (await memory.recall(event,text,analysis,false,!chat)).map(ref)
        if(chat) {
          const omitHistory=noPrevious(text) || !!reference || !!batch || natural || team || inquiry || policy.ignore || policy.discardHistory || policy.overrides.length>0
          ticket.chat={binding,...event,policy:limits,recoveryVersion,scope:analysis.scope,text:choice.instruction,selected:choice.selected,additional:choice.additional,aspectRatio:choice.aspectRatio,
            previousEventKey:previous?.eventKey,refs:ticket.refs,omitHistory,source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
          // 不给图片操作登记可重放的文字断点。普通对话、查单和清单仍须校验原消息。
          const recoverable=recoveryVersion===3
            ? intentRoute(choice.instruction,choice.selected,choice.additional?.length)!=='image'
            : !allowedImages(choice.instruction,0).length && !allowedImages(choice.instruction,2).length
          if(!direct && !selected && pureText && isAgentMarker({marker}) && recoverable) {
            ticket.chat.lease=await createRun(db,ticket.chat,marker,input,chat.prepareTask)
          }
        }
      }
      return ticket
    })
    if(authorized) images.authorize(binding,sessionId,eventId,text)
    if(!blocked && queue.enabled && items.length) void queue.wake()
    // 会话范围不含原话。聊天票据短期保留本人输入，兑换一次即移除。
    recent.set(recentKey,{scope:analysis.scope,eventKey:event.eventKey,expires:Date.now()+1800000})
    return result
  }

  async function context(marker:string,signal:AbortSignal,allowChat:boolean,progress?:(event:ChatProgress)=>void) {
    // 个别适配器未提供 sessionId，先于异步登记结束返回工具结果。
    const ticket=await tickets.take(marker,signal,allowChat?7500:2700)
    if(allowChat && chat && ticket.chat) {
      const notice=ticket.chat.lease && recovery ? await recovery.run(ticket.chat,progress)
        : await chat.respond(ticket.chat,signal,progress)
      return {notice,label:'',rules:[]}
    }
    return store.transaction(ticket.binding,async db=>{
      const memory=memoryStore(db,ticket.binding.employeeId,randomUUID())
      await memory.lock()
      const rules:string[]=[]
      for(const target of ticket.refs) {
        const match=(await memory.current(target.memoryId)).find(x=>x.versionNo===target.versionNo)
        if(!match) continue
        if(ticket.inspect) {
          const status=match.statusCode===Status.Active?'生效':match.statusCode===Status.Disabled?'停用':'待观察'
          const scope=[match.platform,match.shop,match.category,match.purpose,match.product].filter(Boolean).join(' ')||'通用'
          rules.push(scope+' '+match.ruleText+'（'+status+'，版本 '+match.versionNo+'，使用 '+match.useCount+' 次）')
        } else if(match.statusCode===Status.Active) rules.push(match.ruleText)
      }
      return {notice:ticket.notice,label:ticket.inspect?'已记录':'本轮采用',rules}
    })
  }
  async function receipt(path:string,marker:string,source?:{sessionId:string;eventId:string;inputHash:string}) {
    const cancel=path==='/api/v1/agent/cancel'
    // 即使连接池暂时不可用，先中止当前实例的调用。工作区持久化取消意图并重试确认。
    if(cancel) recovery?.cancel(marker)
    const binding=await store.current()
    if(!binding) return
    if(path==='/api/v1/agent/recover') {
      if(source) {
        const match=await store.transaction(binding,db=>db.query(`SELECT 1 FROM app.agent_run WHERE employee_id=$1 AND auth_version=$2
          AND marker=$3 AND event_key=$4 AND input_hash=$5`,[binding.employeeId,binding.version,marker,
          digest('chat',source.sessionId,source.eventId),source.inputHash]))
        if(match.rowCount!==1) return
      }
      return recoverReceipt(store,binding,marker)
    }
    return store.transaction(binding,async db=>{
      const target=cancel?RunStage.Cancelled:RunStage.Delivered
      if(await closeRun(db,binding,marker,target)) return null
      const {rows:[row]}=await db.query('SELECT stage_code FROM app.agent_run WHERE employee_id=$1 AND marker=$2 AND auth_version=$3',
        [binding.employeeId,marker,binding.version])
      // 已提交但确认包丢失时幂等应答。取消重试不得把已结束的任务重新激活。
      if(row && (row.stage_code===target || cancel && row.stage_code>=RunStage.Unconfirmed)) return null
    })
  }
  return {record,context,receipt,cancelAgent:(marker:string)=>recovery?.cancel(marker),enabled:!!chat,close:()=>{clearInterval(timer);recovery?.close()}}
}

/** 插件和入口一对一共享私有套接字。此接口无 TCP 监听、无员工字段、无通用 SQL 或代理能力。 */
export function serveMemory(store:Store,images:ImageApi,keys:DeepSeekKeys) {
  const token=readFileSync('/run/secrets/memory_token','utf8').trim()
  if(!/^[a-f0-9]{64}$/.test(token)) throw Error('无效实例绑定')
  const expected=Buffer.from('Bearer '+token)
  const socket='/run/memory/gateway.sock'
  const service=controller(store,images,keys)
  rmSync(socket,{force:true})
  const server=createServer({requestTimeout:5000},(req,res)=>{
    observe(req, res)
    void (async()=>{
      const presented=Buffer.from(req.headers.authorization??'')
      if(presented.length!==expected.length||!timingSafeEqual(expected,presented)) throw Error()
      if(req.url===imagePath || req.url?.startsWith(imagePath+'/lookup?')) {
        return images.handle(req,res,new URL(req.url,'http://plugin.local'))
      }
      if(req.method!=='POST') throw Error()
      const input=await readInput(req)
      if(req.url && ['/api/v1/agent/recover','/api/v1/agent/cancel','/api/v1/agent/delivered'].includes(req.url)) {
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Content-Type','application/json')
        const source=req.url==='/api/v1/agent/recover' && fields(input,['marker','sessionId','eventId','inputHash'])
          && isAgentMarker({marker:input.marker}) && identifier(input.sessionId) && identifier(input.eventId)
          && typeof input.inputHash==='string' && /^[a-f0-9]{64}$/.test(input.inputHash)
          ? {marker:String(input.marker),sessionId:input.sessionId,eventId:input.eventId,inputHash:input.inputHash} : undefined
        const ref=source??(isAgentMarker(input)?input:undefined)
        if(!ref) return void res.writeHead(400).end(JSON.stringify({code:40001,data:null,message:'参数错误'}))
        const data=await service.receipt(req.url,ref.marker,source)
        if(data===undefined) return void res.writeHead(404).end(JSON.stringify({code:40401,data:null,message:'未找到原任务'}))
        return void res.writeHead(200).end(JSON.stringify({code:200,data,message:'已核对原任务'}))
      }
      if(req.url==='/api/v1/chat') {
        res.setHeader('X-Request-Id',randomUUID())
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Content-Type','application/json')
        if(!fields(input,['marker']) || !identifier(input.marker)) {
          res.writeHead(400).end(JSON.stringify({code:40001,data:null,message:'参数错误'}))
          return
        }
        const abort=new AbortController()
        res.once('close',()=>{if(!res.writableFinished) abort.abort()})
        // 新工作区按需订阅同一请求中的进度。旧工作区仍只收到一次 JSON 答复。
        const stream=req.headers.accept==='text/event-stream'
        if(stream) res.setHeader('Content-Type','text/event-stream; charset=utf-8')
        const progress=stream ? (event:ChatProgress)=>{
          if(abort.signal.aborted) return
          if(!isChatProgress(event)) throw Error('查询进度异常')
          res.write('data: '+JSON.stringify({code:200,data:event,message:'已查询'})+'\n\n')
        } : undefined
        try {
          const context=await service.context(input.marker,abort.signal,true,progress)
          abort.signal.throwIfAborted()
          const reply=context.notice+(context.rules.length ?
            context.label+' '+context.rules.length+' 项记忆。'+context.rules.join('、')+'。':'')
          const data={reply,local:!service.enabled}
          const result=JSON.stringify({code:200,data,message:'已处理'})
          res.end(stream ? 'data: '+result+'\n\n' : result)
        } catch {
          if(res.destroyed) return
          // 已发进度后 HTTP 状态不可改，错误终帧和监控都必须反映失败。
          recordCode(res,50301)
          const failure=JSON.stringify({code:50301,data:null,message:unavailable})
          if(res.headersSent) res.end('data: '+failure+'\n\n')
          else res.writeHead(503,{'Content-Type':'application/json'}).end(failure)
        }
      } else if(req.url==='/turn' && (fields(input,['sessionId','eventId','text','marker','pureText']) ||
        fields(input,['sessionId','eventId','text','marker','pureText','recoveryVersion']) && (input.recoveryVersion===2||input.recoveryVersion===3)) &&
        typeof input.pureText==='boolean' &&
        identifier(input.marker) && identifier(input.sessionId) && identifier(input.eventId) &&
        typeof input.text==='string' && Array.from(input.text).length<=2000) {
        const {sessionId,eventId,text}=input
        await service.record(input.marker,{sessionId,eventId,text},input.pureText,input.recoveryVersion===3?3:input.recoveryVersion===2?2:undefined)
        res.writeHead(204).end()
      } else if(req.url==='/context' && fields(input,['marker']) && identifier(input.marker)) {
        const data=await service.context(input.marker,new AbortController().signal,false)
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data))
      } else throw Error()
    })().catch(()=>{
      req.resume()
      if(res.headersSent) res.destroy()
      else res.writeHead(403).end()
    })
  }).once('close',service.close).listen(socket)
  return Object.assign(server,{cancelAgent:service.cancelAgent})
}
