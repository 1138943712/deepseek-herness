import type { PoolClient } from 'pg'
import type { Turn } from './chat-service.ts'
import { earlierWork, hasWork, latestWork, listLessons, readWork } from './work-records.ts'
import { projectContext } from '../../packages/contracts/project-context.ts'
import { LessonStatus, lessonOptions } from '../../packages/contracts/work-records.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import { noPrevious, projectSelection, reviseBrief, revisionRequest } from './project-edit.ts'
import { teamInstruction } from './team-instruction.ts'
import { autoBriefRoute } from './team-route.ts'

/** 只在新消息登记时按会话查找。断点始终绑定原版本，重启或另一标签页提交后不可漂移到新稿。 */
export async function projectAnchor(db:PoolClient,turn:Turn,revision:string) {
  const selected=projectSelection(turn.text)
  if(selected!==undefined) {
    if(!selected || !turn.policy?.memoryEnabled || turn.selected || turn.additional?.length ||
       turn.refs.length || turn.prior || turn.taskData || turn.aspectRatio) return null
    return await hasWork(db,turn.binding,selected.id,revision,turn.text)?selected.id:null
  }
  const request=revisionRequest(turn.text)
  if(!request || turn.selected || turn.additional?.length || turn.taskData || turn.prior) return
  const {binding,sessionKey,eventKey}=turn
  const current=await latestWork(db,binding,sessionKey,undefined,eventKey,revision)
  if(!current || request.kind==='ambiguous') return null
  if(request.kind!=='restore') return current.id
  const version=request.version??current.versionNo-1
  if(version<1 || version>current.versionNo) return null
  const target=await latestWork(db,binding,sessionKey,version,eventKey,revision)
  return target?.rootId===current.rootId?target.id:null
}

/** 返回 false 表示来源已经撤销。没有可引用版本的显式修订只作本地澄清。 */
export async function prepareProject(db:PoolClient,turn:Turn) {
  const anchor=turn.anchor
  const policy=memoryDirectives(turn.text)
  if(anchor!==undefined) {
    const request=revisionRequest(turn.text)
    if(!request || turn.sources?.length || turn.refs.length || turn.task || turn.prior || turn.selected) return false
    if(!anchor) {
      turn.project={brief:'',blocked:true}
      return true
    }
    const selected=projectSelection(turn.text)
    if(selected!==undefined && (!turn.policy?.memoryEnabled || selected?.id!==anchor)) return false
    if(!await hasWork(db,turn.binding,anchor,turn.lease!.revision,turn.text)) return false
    const work=await readWork(db,turn.binding,anchor)
    if(!work) return false
    if(selected && (request.kind==='compare' || request.kind==='restore')) {
      const version=request.kind==='compare'?work.versionNo-1:request.version
      const prior=version && await earlierWork(db,turn.binding,work,version,turn.lease!.revision)
      if(!prior) turn.project={brief:'',blocked:true}
      else if(request.kind==='compare') turn.project={brief:'',comparison:projectContext().compare(prior,work)}
      else turn.project={parentId:anchor,brief:prior.brief,restore:prior.answer}
      return true
    }
    const brief=reviseBrief(work.brief,request)
    if(!brief) {
      turn.project={brief:'',blocked:true}
      return true
    }
    turn.project={parentId:anchor,brief,resume:request.kind==='continue',...request.kind==='restore'?{restore:work.answer}:{draft:work.answer}}
  }
  if(turn.policy?.memoryEnabled && !noPrevious(turn.text) && !policy.ignore && !policy.discardHistory && !policy.overrides.length &&
    !turn.project?.restore && !turn.task && !turn.selected && !turn.refs.length &&
    (turn.project || teamInstruction(turn.text)!==undefined || autoBriefRoute(turn.text))) {
    const lessons=await listLessons(db,turn.binding)
    const approved=lessons.filter(row=>row.statusCode===LessonStatus.Active && lessonOptions.includes(row.content))
    turn.styles=[...new Set(approved.map(row=>row.content))].slice(0,3)
  }
  return true
}
