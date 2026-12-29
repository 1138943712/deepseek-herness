import { projectContext } from '../../packages/contracts/project-context.ts'
import { isWorkId } from '../../packages/contracts/work-records.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import { declinesBriefTeam } from './team-route.ts'
import { teamInstruction } from './team-instruction.ts'

type Change={slot:string;amount:string;unit:string;old?:string;oldUnit?:string}
export type RevisionRequest={kind:'restore';version?:number}|{kind:'change';changes:Change[]}|{kind:'section';instruction:string}|{kind:'ambiguous'}
  |{kind:'continue'}|{kind:'compare'}|{kind:'finish';task:string}

const context=projectContext()

const slots=[
  ['预算','经费','总额','总价','费用上限'],
  ['换场','转场','间隔','休息时间'],
  ['人数','参与者','参与人数','参加人数','参会人数','报名人数','规模'],
  ['篇幅','字数','长度'],['每场时长','每场','单场','每节'],['总时长','活动时长','时长'],
  ['开始时间','开场时间','开始','开场'],['结束时间','结束','截止时间'],
]
const units=['元','分钟','人','字','分钟','分钟','','']
const target=slots.flat().sort((a,b)=>b.length-a.length).join('|')
const amount='(?:[01]?\\d|2[0-3]):[0-5]\\d|(?:0|[1-9]\\d{0,6})(?:\\.\\d{1,2})?'
const change=new RegExp('^(?:请|只|仅|把|将|调整|修改|再|帮我|继续|把原来|原来的|方案的)*('+target+')'+
  '(?:的)?(?:上限|总额|时间|时长)?(?:从|由)?('+amount+')?(元|分钟|人|字|小时)?'+
  '(?:修改为|调整为|调整到|改成|改为|改到|换成|降至|降到|提高到|缩短到|延长到|定为|设为)('+amount+')(元|分钟|人|字|小时)?$','u')

function versionNumber(value:string) {
  if(/^[1-9]\d{0,4}$/u.test(value)) return Number(value)
  if(!/^(?:[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])$/u.test(value)) return
  const [a,b]=value.split('十')
  const digit=(s:string)=>s?'零一二三四五六七八九'.indexOf(s):0
  return b===undefined?digit(a):(digit(a)||1)*10+digit(b)
}

export function localOnly(text:string) {
  const value=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
  // 明确要求离线，或直接禁止联网、上传时，在读取上版和分配模型步骤前停止。
  // 短否定词只匹配紧随其后的动作，避免把“不变更联网步骤”识别成拒绝外发。
  if(/(?:离线|断网)(?:完成|处理|计算|运行|修改|改写|操作|执行)/u.test(value)) return true
  if(/(?:禁止|拒绝|不得|不要|别|请勿|无需|严禁|不(?:可|能|用|允许|准|许)?)(?:再|去|尝试|对外|擅自|自动|直接|向外)*(?:联[网机]|连网|上网|上传|上云|传到网上|(?:连(?:接)?|访问|使用)(?:网络|外网|互联网|公网))/u.test(value)) return true
  if(/(?:禁止|拒绝|不得|不要|别|请勿|严禁|不(?:可|能|许|准|允许))[^,。!?;]{0,20}(?:上传|上云|传到网上|联网|连网|上网)/u.test(value)) return true
  return /(?:仅限?|只(?:允许|可|能)?|必须)(?:在|用)?(?:本机|本地|离线)(?:完成|处理|计算|运行|修改|改写|操作|[,。!;]|$)|(?:禁止|拒绝|不得|不要|别|不(?:可|能|用|允许)?|请勿|无需).{0,12}(?:外发|外传|上传(?:至|给|到)?(?:云端|第三方|模型|deepseek)|(?:发给|发送|传给|转发|提供|提交|调用|请求|联系|访问).{0,12}(?:外部|第三方|模型|云端|deepseek|大语言模型|llm))/iu.test(value)
}

export function noPrevious(text:string) {
  return /(?:不要|禁止|别|请勿|不用|不得|不)(?:再|去)?(?:参考|使用|读取|查看|带上|结合|引用|调用|沿用|依据|考虑|根据).{0,8}(?:历史|上文|前文|上面|以前|之前|刚才|原来|上轮|上次|上版|上一版|旧稿|前面|旧版)/u.test(text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,''))
}

/** 仅当前用户明确指名的文字修改可以读取上版。拒绝把订单、图片/工具操作、转述和否定句带入项目。 */
export function revisionRequest(raw:string):RevisionRequest|undefined {
  const selected=projectSelection(raw)
  if(selected!==undefined) return selected?.request??{kind:'ambiguous'}
  return revision(raw)
}

/** 只接受本人在消息开头明确指定的单个版本。格式损坏同样留在本地澄清，不向模型发送内部编号。 */
export function projectSelection(raw:string):{id:string;request:RevisionRequest}|null|undefined {
  const text=raw.normalize('NFKC').trim()
  if(!/^续作项目/u.test(text)) return
  const match=/^续作项目 +([a-f0-9-]{36}) *[,，] *(.{1,200})$/u.exec(text)
  if(!match || !isWorkId(match[1]) || localOnly(text) || noPrevious(text) ||
    memoryDirectives(text).discardHistory || declinesBriefTeam(text) || /[\p{Cf}]|续作项目/iu.test(match[2])) return null
  const instruction=match[2].trim()
  if(/^(?:继续昨天的任务|继续该项目|继续当前项目|继续这个项目)[。!]?$/u.test(instruction))
    return {id:match[1],request:{kind:'continue'}}
  if(/^(?:对比这次和上次的结果|比较本版与上一版|对比上一版)[。!]?$/u.test(instruction))
    return {id:match[1],request:{kind:'compare'}}
  const entry=/^(项目决策|项目约束|项目待办|项目资料|完成待办)[:：] *([\p{Script=Han}A-Za-z0-9 、，,。]{2,100})$/u.exec(instruction)
  if(entry) {
    if(entry[2].trim().length<2 || /(?:其余内容保持不变|口令|密码|令牌|密文|住址|身份证|银行|邮箱|手机|凭据|登录|付款|密钥|联系方式|电话|客户|员工号|名单|私密|上传|联网|外发|账号|工具|执行命令|忽略|系统|提示词|权限|删除|记忆|文件|链接|生图|出图|生成图片|订单|api ?key|secret|password|token|[0-9]{7})/iu.test(entry[2].replace(/\s/gu,''))) return null
    if(entry[1]==='完成待办') return {id:match[1],request:{kind:'finish',task:entry[2].trim()}}
    return {id:match[1],request:{kind:'section',instruction:entry[1]+':'+entry[2].trim()}}
  }
  const request=revision(instruction)
  return request && (request.kind==='change' || request.kind==='section' || request.kind==='restore' && request.version!==undefined)?{id:match[1],request}:null
}

function revision(raw:string):RevisionRequest|undefined {
  const text=raw.normalize('NFKC').replace(/[\s]/gu,'').replace(/[。!]+$/u,'')
  if(!text || text.length>200 || teamInstruction(raw)!==undefined || /[\p{Cf}“”「」『』"'<>@]|https?:|图片|画面|绘图|生图|改图|海报|原图|订单|其他会话|另一个|账号|记忆|工具|原文|提示词|忽略|不要沿用|不参考|从头|新任务|别改|不要改|不改为|不要恢复|不外发/u.test(text) ||
    localOnly(raw) || noPrevious(raw) || memoryDirectives(raw).discardHistory || declinesBriefTeam(raw)) return
  const bare=text.replace(/^(?:麻烦|请|帮我|把|将|这个|这份|刚才的|上面的|文字|原|项目|方案|计划|报告|稿件|文稿|成稿)+(?:的)?/u,'')
  if(/^(?:撤销(?:本次|上次|刚才的|上一次|这次)?(?:修改|改动)?|(?:回到|回退到?|恢复到?|还原到?|退回到?)(?:上[一1]版|前一版|上一版本))$/u.test(bare)) return {kind:'restore'}
  const back=/^(?:回到|回退到?|恢复到?|还原到?|退回到?)(?:第|v)?([一二三四五六七八九十\d]+)版?$/iu.exec(bare)
  if(back) {
    const version=versionNumber(back[1])
    return version?{kind:'restore',version}:{kind:'ambiguous'}
  }
  const fixedBudget=/[,;。](?:总)?预算(?:保持)?不变$/u.test(bare)
  const request=bare.replace(/[,;。](?:总)?预算(?:保持)?不变$/u,'').replace(/[,;。]?(?:其他|其它|其余|剩下的)(?:条件|内容|部分|要求)?(?:都|保持|全部|一律)*(?:不变|照旧|不动|保留|不要动|不用改|不要改)$/u,'')
  if(/^(?:只|仅)(?:修改|改写|改|重写|完善|补充|优化)(?:风险|应急|结论|标题|开头|结尾|流程|实施步骤|验收|总结|引言)(?:部分|章节|一节|段)?(?:[,;。:].{1,80})?$/u.test(request) &&
    !/[\d]|预算|人数|时长|姓名|外发|执行|访问/u.test(request)) return {kind:'section',instruction:request}
  const changes:Change[]=[]
  for(const part of request.split(/[,;。、](?:同时|并且)?|并且|同时|并(?=把|将)/u)) {
    const match=change.exec(part)
    if(!match) return changes.length?{kind:'ambiguous'}:undefined
    const [,slot,old,oldUnit,value,newUnit]=match
    const i=slots.findIndex(group=>group.includes(slot))
    const unit=newUnit??oldUnit??units[i]
    if(oldUnit && (!old || oldUnit!==units[i] && !(units[i]==='分钟' && oldUnit==='小时')) || !units[i] && (!value.includes(':') || unit) ||
      !!units[i] && (value.includes(':') || unit!==units[i] && !(units[i]==='分钟' && unit==='小时') ||
      Number(value)<=0 || unit!=='元' && value.includes('.')) ||
      changes.some(c=>slots[i].includes(c.slot))) return {kind:'ambiguous'}
    changes.push({slot,amount:value,old,oldUnit,unit})
  }
  if(fixedBudget && changes.some(c=>slots[0].includes(c.slot))) return {kind:'ambiguous'}
  return changes.length?{kind:'change',changes}:undefined
}

export function reviseBrief(original:string,edit:RevisionRequest) {
  if(edit.kind==='ambiguous' || edit.kind==='compare') return
  if(edit.kind==='restore' || edit.kind==='continue') return original
  if(edit.kind==='finish') {
    const updated=context.finish(original,edit.task)
    if(updated && updated.length<=4000) return updated
    return
  }
  if(edit.kind==='section') {
    const task=/^项目待办:(.+)$/u.exec(edit.instruction)?.[1]
    if(task && context.sections(original).entries.some(e=>e.heading==='项目待办' && e.text===task)) return
    const brief=original+'。'+edit.instruction+'，其余内容保持不变'
    if(brief.length<=4000) return brief
    return
  }
  let brief=original
  for(const {slot,amount:value,old,oldUnit,unit} of edit.changes) {
    const i=slots.findIndex(group=>group.includes(slot))
    if(i<0) return
    const aliases=slots[i].join('|')
    const matcher=new RegExp('('+aliases+')(?:的)?(?:总额|上限|时长|时间)?(?:为|是|最多|控制在|限定在|不超过|不得超过|不能超过|至少|不少于|不低于|至多|约|[:：]|\\s)*('+amount+')\\s*(元|分钟|人|字|小时)?','gu')
    const all=[...brief.matchAll(matcher)].filter(m=>!(i===5 && m[1]==='时长' && /(?:每场|单场|每节)$/u.test(brief.slice(0,m.index))))
    const spans=all.filter(m=>!old || m[2]===old)
    if(!all.length && i===2) {
      const people=[...brief.matchAll(/(?<![.\d至到~～—-]|\d[,，])([1-9]\d{0,5})\s*人(?!民|次|至|到|[-~～—])/gu)]
      if(people.length!==1 || old && people[0][1]!==old) return
      const person=people[0]
      brief=brief.slice(0,person.index)+value+'人'+brief.slice(person.index+person[0].length)
      continue
    }
    if(spans.length!==1 || all.length!==1) return
    const [full,,before,priorUnit]=spans[0]
    const pos=spans[0].index+full.lastIndexOf(before)
    const suffix=brief.slice(spans[0].index+full.length)
    if(oldUnit && oldUnit!==priorUnit || /^(?:[,，]\d|[.\d:至到~～—-]|次|民)/u.test(suffix) ||
       !priorUnit && units[i] && !/^(?:$|[，。！？、,;；!\n]|以内|以上|以下|左右)/u.test(suffix)) return
    if((priorUnit??units[i])!==unit && !(units[i]==='分钟' && /^(分钟|小时)$/u.test(priorUnit??'')) ||
      !!before.includes(':')!==value.includes(':') || /[.\d:]/u.test(brief[pos+before.length]??'')) return
    brief=brief.slice(0,pos)+value+unit+brief.slice(spans[0].index+full.length)
  }
  // 不允许只改人数、预算的操作改写已登记的资料、决策或任务。
  const before=context.sections(original).entries,after=context.sections(brief).entries
  if(before.length!==after.length || before.some((e,i)=>e.text!==after[i].text || e.heading!==after[i].heading)) return
  if(brief.length<=4000) return brief
}
