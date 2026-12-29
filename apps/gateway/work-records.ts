import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { PoolClient } from 'pg'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'
import { fields, positive } from '../../packages/contracts/memory.ts'
import { isLesson, isWork, isWorkId, LessonStatus, lessonStyleRegistry, type Lesson, type LessonAction,
  type Work, type WorkPage, type WorkSummary } from '../../packages/contracts/work-records.ts'
import { projectSelection } from './project-edit.ts'
import type { Turn } from './chat-service.ts'
import { digest, memoryStore } from './memory-store.ts'
import { Rejected, type Binding } from './store.ts'

/** 仅在 Store.transaction 内使用。密钥与主断点分域，接管者变化不改变分支身份。 */
function cryptoFor(kind:'work'|'branch',binding:Binding,...references:(string|number|null)[]) {
  const aad=Buffer.from(JSON.stringify([binding.employeeId,binding.version,...references]))
  const token=readFileSync('/run/secrets/memory_token','utf8').trim()
  if(!token) throw new Rejected(Reason.Unavailable)
  const key=Buffer.from(hkdfSync('sha256',token,aad,'dsh-agent-'+kind+'-v1',32))
  return {
    seal(data:unknown) {
      const iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',key,iv)
      cipher.setAAD(aad)
      return Buffer.concat([iv,cipher.update(JSON.stringify(data),'utf8'),cipher.final(),cipher.getAuthTag()])
    },
    open(value:Buffer):unknown {
      try {
        const decipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12))
        decipher.setAAD(aad)
        decipher.setAuthTag(value.subarray(-16))
        return JSON.parse(Buffer.concat([decipher.update(value.subarray(12,-16)),decipher.final()]).toString())
      } catch { throw new Rejected(Reason.Unavailable) }
    },
  }
}
const hashPattern=/^[a-f0-9]{64}$/u
function branchKey(turn:Turn,step:number,inputHash:string) {
  const {binding,eventKey,lease}=turn
  if(!lease || !positive(step) || step>32 || !hashPattern.test(inputHash)) throw new Rejected(Reason.InvalidField)
  return [binding.employeeId,eventKey,step,binding.version,lease.owner,lease.revision,inputHash]
}

/** 与原步骤的成功计量同事务写入。主键冲突或执行权丢失均禁止覆盖。 */
export async function saveBranch(db:PoolClient,turn:Turn,step:number,inputHash:string,value:unknown) {
  const key=branchKey(turn,step,inputHash)
  const data=cryptoFor('branch',turn.binding,turn.eventKey,step,inputHash,turn.lease?.revision??'').seal(value)
  const result=await db.query(`INSERT INTO app.agent_branch(employee_id,event_key,step_no,auth_version,input_hash,expires_at,ciphertext)
    SELECT r.employee_id,r.event_key,u.step_no,r.auth_version,$7,r.recover_until,$8
    FROM app.agent_run r JOIN app.chat_usage u USING(employee_id,event_key)
    WHERE r.employee_id=$1 AND r.event_key=$2 AND u.step_no=$3 AND u.status_code=20
      AND r.auth_version=$4 AND r.execution_id=$5 AND r.memory_revision=$6 AND r.stage_code=20
      AND r.lease_until>clock_timestamp() AND r.recover_until>clock_timestamp() FOR UPDATE OF r`,[...key,data])
  if(result.rowCount!==1) throw new Rejected(Reason.StaleVersion)
}

/** 只能恢复同一分支，损坏的密文与丢失的回执都不得让上层重发。 */
export async function readBranch(db:PoolClient,turn:Turn,step:number,inputHash:string):Promise<unknown> {
  const {rows:[row]}=await db.query<{ciphertext:Buffer}>(`SELECT b.ciphertext FROM app.agent_branch b
    JOIN app.agent_run r USING(employee_id,event_key,auth_version) JOIN app.chat_usage u ON u.employee_id=b.employee_id AND u.event_key=b.event_key AND u.step_no=b.step_no
    WHERE b.employee_id=$1 AND b.event_key=$2 AND b.step_no=$3 AND u.status_code=20
      AND b.auth_version=$4 AND r.execution_id=$5 AND r.memory_revision=$6 AND b.input_hash=$7
      AND r.stage_code IN (10,20) AND r.lease_until>clock_timestamp() AND r.recover_until>clock_timestamp()
      AND b.expires_at>clock_timestamp()`,branchKey(turn,step,inputHash))
  if(row) return cryptoFor('branch',turn.binding,turn.eventKey,step,inputHash,turn.lease?.revision??'').open(row.ciphertext)
}

interface WorkRow {
  id:string; root_id:string; parent_id:string|null; version_no:number; created_at:Date
  event_key:string; ciphertext:Buffer
}
const workColumns='w.id,w.root_id,w.parent_id,w.version_no,w.created_at,w.event_key,w.ciphertext'
function decodeWork(binding:Binding,row:WorkRow):Work {
  const saved=cryptoFor('work',binding,row.event_key,row.id,row.root_id,row.parent_id,row.version_no).open(row.ciphertext)
  if(!fields(saved,['question','brief','answer']) || typeof saved.question!=='string') throw new Rejected(Reason.Unavailable)
  const title=Array.from((projectSelection(saved.question)!==undefined?String(saved.brief):saved.question).trim().replace(/\s+/gu,' ')).slice(0,80).join('')
  const work={id:row.id,rootId:row.root_id,parentId:row.parent_id,versionNo:row.version_no,
    createdAt:row.created_at.toISOString(),title,...saved}
  if(!isWork(work)) throw new Rejected(Reason.Unavailable)
  return work
}

/** 在主断点转为待交付之后同事务写入，不让未交付、已取消和过期的草稿出现在任务中心。 */
export async function saveWork(db:PoolClient,turn:Turn,answer:string,parentId?:string,brief=turn.text):Promise<string> {
  const {binding,eventKey,lease,sessionKey}=turn
  if(!lease || ![answer,brief,turn.text].every(text=>text.trim() && text.length<=262144) ||
     (parentId!==undefined && !isWorkId(parentId))) throw new Rejected(Reason.InvalidField)
  await memoryStore(db,binding.employeeId,randomUUID()).lock()
  const id=randomUUID()
  let rootId:string=id
  let versionNo=1
  if(parentId) {
    const selected=turn.anchor===parentId && projectSelection(turn.text)?.id===parentId
    const {rows:[parent]}=await db.query<{root_id:string;next:number}>(`SELECT p.root_id,
      (SELECT max(version_no)+1 FROM app.agent_work w WHERE w.employee_id=p.employee_id AND w.root_id=p.root_id) AS next
      FROM app.agent_work p JOIN app.memory_event e USING(employee_id,event_key)
      JOIN app.agent_run r USING(employee_id,event_key,auth_version)
      WHERE p.employee_id=$1 AND p.auth_version=$2 AND p.id=$3 AND (e.session_key=$4 OR $6)
        AND r.memory_revision=$5 AND ($6 OR r.changed_at>clock_timestamp()-interval '24 hours')`,
      [binding.employeeId,binding.version,parentId,sessionKey,lease.revision,selected])
    if(!parent) throw new Rejected(Reason.StaleVersion)
    // 数据库只为本次员工、消息与版本的明确指名放宽同会话和时效限制，连接归还后不保留。
    if(selected) await db.query("SELECT set_config('app.selected_work',$1,true)",[eventKey+'/'+parentId])
    rootId=parent.root_id
    versionNo=parent.next
  }
  const key=cryptoFor('work',binding,eventKey,id,rootId,parentId??null,versionNo)
  const data=key.seal({question:turn.text,brief,answer})
  const result=await db.query(`INSERT INTO app.agent_work(employee_id,id,event_key,auth_version,root_id,parent_id,version_no,ciphertext)
    SELECT r.employee_id,$2,r.event_key,r.auth_version,$5,$6,$7,$8 FROM app.agent_run r
      JOIN app.memory_event e USING(employee_id,event_key)
    WHERE r.employee_id=$1 AND r.event_key=$3 AND r.auth_version=$4 AND r.stage_code=30 AND e.session_key=$9
      AND r.parent_work_id IS NOT DISTINCT FROM $6::uuid AND r.memory_revision=$10 AND r.marker=$11 AND r.input_hash=$12 AND r.recover_until>clock_timestamp()`,
    [binding.employeeId,id,eventKey,binding.version,rootId,parentId??null,versionNo,data,sessionKey,
     lease.revision,lease.marker,lease.inputHash])
  if(result.rowCount!==1) throw new Rejected(Reason.StaleVersion)
  return id
}

/** RLS 已限定本人已交付版本。明细和续作选择分别保留历史访问与近期同一记忆版本约束。 */
export async function hasWork(db:PoolClient,binding:Binding,id:string,revision?:string,instruction?:string):Promise<boolean> {
  if(!isWorkId(id)) return false
  const result=await db.query(`SELECT 1 FROM app.agent_work w JOIN app.agent_run r USING(employee_id,event_key,auth_version)
    WHERE w.employee_id=$1 AND w.auth_version=$2 AND w.id=$3 AND ($4::text IS NULL OR
      (r.memory_revision=$4 AND ($5 OR r.changed_at>clock_timestamp()-interval '24 hours')))`,
    [binding.employeeId,binding.version,id,revision??null,!!instruction && projectSelection(instruction)?.id===id])
  return result.rowCount===1
}
export async function readWork(db:PoolClient,binding:Binding,id:string):Promise<Work|undefined> {
  if(!isWorkId(id)) return
  const {rows:[row]}=await db.query<WorkRow>('SELECT '+workColumns+`
    FROM app.agent_work w WHERE w.employee_id=$1 AND w.auth_version=$2 AND w.id=$3`,
    [binding.employeeId,binding.version,id])
  if(row) return decodeWork(binding,row)
}
// 只从显式选中版本的同一项目取更早的版本，不能通过引用旧版访问其后的内容。
export async function earlierWork(db:PoolClient,binding:Binding,selected:Work,version:number,revision:string) {
  if(!positive(version) || version>=selected.versionNo || !isWorkId(selected.id)) return
  const {rows:[row]}=await db.query<WorkRow>('SELECT '+workColumns+`
    FROM app.agent_work p JOIN app.agent_work w USING(employee_id,auth_version,root_id)
    JOIN app.agent_run r ON r.employee_id=w.employee_id AND r.auth_version=w.auth_version AND r.event_key=w.event_key
    JOIN app.agent_run s ON s.employee_id=p.employee_id AND s.auth_version=p.auth_version AND s.event_key=p.event_key
    WHERE p.employee_id=$1 AND p.auth_version=$2 AND p.id=$3 AND w.version_no=$4 AND w.version_no<p.version_no
      AND r.memory_revision=$5 AND s.memory_revision=$5 AND r.stage_code=40 AND s.stage_code=40`,
    [binding.employeeId,binding.version,selected.id,version,revision])
  if(row && row.root_id===selected.rootId) return decodeWork(binding,row)
}

export async function latestWork(db:PoolClient,binding:Binding,sessionKey:string,versionNo?:number,
  eventKey?:string,revision?:string):Promise<Work|undefined> {
  if(!hashPattern.test(sessionKey) || (versionNo!==undefined && !positive(versionNo))) return
  if(!revision && !eventKey) return
  const {rows:[row]}=await db.query<WorkRow>(`WITH latest AS (
      SELECT event_key FROM app.memory_event WHERE employee_id=$1 AND session_key=$3
        AND event_key IS DISTINCT FROM $4 ORDER BY created_at DESC,event_key DESC LIMIT 1
    ), current_revision AS (
      SELECT coalesce($6::text,(SELECT memory_revision FROM app.agent_run WHERE employee_id=$1 AND event_key=$4)) AS revision
    )
    SELECT `+workColumns+` FROM latest l JOIN app.agent_work recent ON recent.employee_id=$1 AND recent.event_key=l.event_key
      JOIN app.agent_run last_run ON last_run.employee_id=$1 AND last_run.event_key=l.event_key
      JOIN app.agent_work w ON w.employee_id=$1 AND w.root_id=recent.root_id
      JOIN app.memory_event e ON e.employee_id=$1 AND e.event_key=w.event_key AND e.session_key=$3
      JOIN app.agent_run r ON r.employee_id=$1 AND r.event_key=w.event_key CROSS JOIN current_revision c
    WHERE w.auth_version=$2 AND recent.auth_version=$2 AND ($5::integer IS NULL OR w.version_no=$5)
      AND r.memory_revision=c.revision AND last_run.memory_revision=c.revision
      AND least(r.changed_at,last_run.changed_at)>clock_timestamp()-interval '24 hours'
    ORDER BY w.version_no DESC LIMIT 1`,[binding.employeeId,binding.version,sessionKey,eventKey??null,versionNo??null,revision??null])
  if(row) return decodeWork(binding,row)
}
export async function listWorks(db:PoolClient,binding:Binding,pageNum=1,pageSize=20):Promise<WorkPage> {
  if(!positive(pageNum) || !positive(pageSize) || pageSize>100) throw new Rejected(Reason.InvalidField)
  const {rows}=await db.query<WorkRow & {total:number}>(`SELECT page.*,totals.total FROM
    (SELECT count(*)::int AS total FROM app.agent_work WHERE employee_id=$1 AND auth_version=$2) totals
    LEFT JOIN (SELECT `+workColumns+` FROM app.agent_work w WHERE w.employee_id=$1 AND w.auth_version=$2
      ORDER BY w.created_at DESC,w.id DESC LIMIT $3 OFFSET $4) page ON true
    ORDER BY page.created_at DESC,page.id DESC`,[binding.employeeId,binding.version,pageSize,(pageNum-1)*pageSize])
  const list:WorkSummary[]=rows.filter(row=>row.id).map(row=>{
    const {id,rootId,parentId,versionNo,createdAt,title}=decodeWork(binding,row)
    return {id,rootId,parentId,versionNo,createdAt,title}
  })
  return {list,total:rows[0].total,pageNum,pageSize}
}

async function audit(db:PoolClient,requestId:string,id:string) {
  await db.query('SELECT app.audit($1,$2,$3,$4,NULL)',[requestId,AuditAction.MemoryChange,AuditOutcome.Success,id])
}
/** 删除整个项目及关联建议。失败时不登记成功审计，也不删原始计量和聊天。 */
export async function deleteWork(db:PoolClient,binding:Binding,id:string,requestId:string=randomUUID()):Promise<boolean> {
  if(!isWorkId(id)) return false
  await memoryStore(db,binding.employeeId,requestId).lock()
  const result=await db.query<{id:string}>(`DELETE FROM app.agent_work WHERE employee_id=$1 AND auth_version=$2
    AND id=(SELECT root_id FROM app.agent_work WHERE employee_id=$1 AND auth_version=$2 AND id=$3)
    RETURNING id`,[binding.employeeId,binding.version,id])
  if(result.rowCount!==1) return false
  await audit(db,requestId,result.rows[0].id)
  return true
}

interface LessonRow {
  id:string; work_id:string; status_code:number; style_code:number; version_no:number; changed_at:Date
}
function styleCode(content:unknown) {
  const option=Object.entries(lessonStyleRegistry.labels).find(([,text])=>text===content)
  if(!option) throw new Rejected(Reason.InvalidField)
  return Number(option[0])
}
function decodeLesson(row:LessonRow):Lesson {
  const content=Object.entries(lessonStyleRegistry.labels).find(([code])=>Number(code)===row.style_code)?.[1]
  const lesson={id:row.id,workId:row.work_id,versionNo:row.version_no,statusCode:row.status_code,content,
    changedAt:row.changed_at.toISOString()}
  if(!isLesson(lesson)) throw new Rejected(Reason.Unavailable)
  return lesson
}
const lessonColumns='id,work_id,status_code,style_code,version_no,changed_at'
export async function listLessons(db:PoolClient,binding:Binding):Promise<Lesson[]> {
  const {rows}=await db.query<LessonRow>('SELECT '+lessonColumns+` FROM app.agent_lesson
    WHERE employee_id=$1 AND auth_version=$2 ORDER BY changed_at DESC,id DESC`,[binding.employeeId,binding.version])
  return rows.map(decodeLesson)
}
export async function lessonRevision(db:PoolClient,employeeId:string):Promise<string> {
  const {rows:[row]}=await db.query<{revision:string|null}>(`SELECT string_agg(
    id::text||':'||version_no::text||':'||style_code::text,',' ORDER BY id) AS revision
    FROM app.agent_lesson WHERE employee_id=$1 AND status_code=20`,[employeeId])
  return row.revision ? digest('lesson-v1',row.revision) : ''
}

/** 只有本人选择的固定建议可入库，不采集模型或自由文本，创建与编辑后需再次确认。 */
export async function createLesson(db:PoolClient,binding:Binding,workId:string,feedback:string,
  content=feedback,requestId:string=randomUUID()):Promise<Lesson> {
  if(!isWorkId(workId) || feedback!==content) throw new Rejected(Reason.InvalidField)
  const code=styleCode(content)
  await memoryStore(db,binding.employeeId,requestId).lock()
  if(!await hasWork(db,binding,workId)) throw new Rejected(Reason.NotFound)
  const {rows:[row]}=await db.query<LessonRow>(`INSERT INTO app.agent_lesson(employee_id,id,work_id,auth_version,style_code)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING `+lessonColumns,
    [binding.employeeId,randomUUID(),workId,binding.version,code])
  if(!row) throw new Rejected(Reason.Conflict)
  await audit(db,requestId,row.id)
  return decodeLesson(row)
}
export async function changeLesson(db:PoolClient,binding:Binding,id:string,versionNo:number,action:LessonAction,
  content?:string,requestId:string=randomUUID()):Promise<Lesson|null> {
  if(!isWorkId(id) || !positive(versionNo) || !['enable','disable','edit','delete'].includes(action) ||
     (action!=='edit' && content!==undefined)) throw new Rejected(Reason.InvalidField)
  const code=action==='edit'?styleCode(content):undefined
  await memoryStore(db,binding.employeeId,requestId).lock()
  const params=[binding.employeeId,binding.version,id]
  const {rows:[old]}=await db.query<LessonRow>('SELECT '+lessonColumns+` FROM app.agent_lesson
    WHERE employee_id=$1 AND auth_version=$2 AND id=$3 FOR UPDATE`,params)
  if(!old) throw new Rejected(Reason.NotFound)
  if(old.version_no!==versionNo) throw new Rejected(Reason.StaleVersion)
  const where=' WHERE employee_id=$1 AND auth_version=$2 AND id=$3 AND version_no=$4'
  if(action==='delete') {
    const result=await db.query('DELETE FROM app.agent_lesson'+where,[...params,versionNo])
    if(result.rowCount!==1) throw new Rejected(Reason.StaleVersion)
    await audit(db,requestId,id)
    return null
  }
  const status=action==='enable'?LessonStatus.Active:action==='disable'?LessonStatus.Disabled:LessonStatus.Pending
  if(code!==undefined && code!==old.style_code) {
    const duplicate=await db.query(`SELECT 1 FROM app.agent_lesson WHERE employee_id=$1 AND auth_version=$2
      AND work_id=$3 AND style_code=$4`,[binding.employeeId,binding.version,old.work_id,code])
    if(duplicate.rowCount) throw new Rejected(Reason.Conflict)
  }
  const {rows:[row]}=await db.query<LessonRow>(
    'UPDATE app.agent_lesson SET status_code=$5,style_code=$6,version_no=version_no+1'+where+' RETURNING '+lessonColumns,
    [...params,versionNo,status,code??old.style_code])
  if(!row) throw new Rejected(Reason.StaleVersion)
  await audit(db,requestId,id)
  return decodeLesson(row)
}
