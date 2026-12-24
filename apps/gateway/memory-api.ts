import type { IncomingMessage } from 'node:http'
import type { PoolClient } from 'pg'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'
import { parseMemory, type Mutation } from '../../packages/contracts/memory.ts'
import { analyze, type Scope } from '../../packages/contracts/memory-rules.ts'
import { digest, memoryStore } from './memory-store.ts'
import { Rejected, type Binding, type Store } from './store.ts'

export async function readInput(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Rejected(Reason.InvalidField)
  const chunks:Buffer[]=[]
  let length=0
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    if (!Buffer.isBuffer(chunk) || (length+=chunk.length)>16384) throw new Rejected(Reason.InvalidField)
    chunks.push(chunk)
  }
  try {
    const parsed:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
    return parsed
  } catch { throw new Rejected(Reason.InvalidField) }
}

// 只撤销在途的同一主题和场景。共同来源的其他项目可以独立完成。
// 服务回写前按仍在任务中的项目取交集，不能让迟到的复核覆盖新版本。
export async function cancelOlder(db:PoolClient,employee:string,item:Scope & {topicCode:number}) {
  const {category,platform,shop,purpose,product,topicCode}=item
  const key=JSON.stringify({category,platform,shop,purpose,product,topicCode})
  await db.query(`WITH remaining AS (
      SELECT event_key, (SELECT jsonb_agg(c) FROM jsonb_array_elements(payload) c WHERE NOT (c @> $2::jsonb)) AS kept
      FROM app.memory_review WHERE employee_id=$1 AND status_code IN (10,20)
        AND payload @> jsonb_build_array($2::jsonb)
    ) UPDATE app.memory_review r SET payload=k.kept,
       status_code=CASE WHEN k.kept IS NULL THEN 60 ELSE r.status_code END,
       lease_until=CASE WHEN k.kept IS NULL THEN NULL ELSE r.lease_until END
    FROM remaining k WHERE r.employee_id=$1 AND r.event_key=k.event_key AND r.status_code IN (10,20)`,[employee,key])
}

export async function changeMemory(db:PoolClient,employee:string,requestId:string,edit:Mutation) {
  const store=memoryStore(db,employee,requestId)
  const row=await store.detail(edit.memoryId)
  await cancelOlder(db,employee,row)
  return store.mutate(edit)
}

export async function memoryRequest(req:IncomingMessage,url:URL,store:Store,binding:Binding,requestId:string) {
  const request=parseMemory(req.method,url,req.method==='GET'?undefined:await readInput(req))
  if (!request) throw new Rejected(Reason.InvalidField)
  try {
    return await store.transaction(binding,async db=>{
      const employee=binding.employeeId
      const memory=memoryStore(db,employee,requestId)
      if(request.action==='list') return {data:await memory.list(request.page),message:'查询成功'}
      if(request.action==='detail') return {data:await memory.detail(request.memoryId),message:'查询成功'}
      await memory.lock()
      if(request.action==='add') {
        const {sessionId,eventId,text}=request.input
        const event={eventKey:digest('panel',sessionId,eventId),sessionKey:digest('panel',sessionId)}
        const {candidates}=analyze(text)
        let saved=0
        // 面板是员工主动录入，和聊天自动整理共用相同的安全词表，不调用外部模型。
        if(await memory.claim(event)) {
          for(const item of candidates) {
            await cancelOlder(db,employee,item)
            await memory.learn(event,item)
            saved++
          }
        }
        return {data:{saved},message:saved?'录入成功':'没有新增可保存的偏好'}
      }
      const data=await changeMemory(db,employee,requestId,request)
      return {data,message:data?'记忆已更新':'已删除全部版本'}
    })
  } catch(error) {
    if(error instanceof Rejected && error.code!==Reason.Unauthenticated) {
      await store.audit(binding,requestId,AuditAction.MemoryChange,AuditOutcome.Denied,error.code)
    }
    throw error
  }
}
