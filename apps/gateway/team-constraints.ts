import { amount } from './task-data-decimal.ts'
import { parseScalar } from './task-input-rows.ts'

export interface BriefConstraints {
  readonly version:1
  readonly names:readonly string[]
  readonly clauses:readonly string[]
}

const closers=new Map(Object.entries({'“':'”','‘':'’','「':'」','『':'』','《':'》','（':'）','(':')','[':']','"':'"',"'":"'"}))

// 只在引号和括号外分句。保留小数、千分位、时间、顿号列表及未闭合引号内的原文。
function parts(text:string,list=false) {
  const result:string[]=[],stack:string[]=[]
  let start=0
  for(let i=0;i<text.length;i++) {
    const char=text[i]
    if((char==='"'||char==="'") && text[i-1]==='\\') continue
    if(char==="'" && /[a-z]/iu.test(text[i-1]??'') && /[a-z]/iu.test(text[i+1]??'')) continue
    if(char===stack.at(-1)) { stack.pop(); continue }
    const closer=closers.get(char)
    if(closer) stack.push(closer)
    const end=list ? char==='、' || /[社店屋局司团室会心校院馆学”’」』"'》][和与及]/u.test(text.slice(i-1,i+1))
      : /[，,。；;！？!?\r\n]/u.test(char)
    if(stack.length || !end) continue
    if(char===',' && /\d/u.test(text[i-1]??'') && /\d/u.test(text[i+1]??'')) continue
    result.push(text.slice(start,i).trim())
    start=i+1
  }
  result.push(text.slice(start).trim())
  return result.filter(Boolean)
}

const quoted=/^[“‘「『"'《]([^”’」』"'》]+)[”’」』"'》]/u
const institution=/(?:书社|书屋|书店|书局|公司|集团|工作室|协会|基金会|中心|俱乐部|大学|中学|小学|学院|图书馆|博物馆)$/u

function requiredNames(clauses:string[]) {
  const names=new Set<string>()
  for(const clause of clauses) {
    if(/(?:不|别|无需|请勿|禁止|避免|可省略).{0,8}(?:写|明|提|保留|全称|全名|名称)/u.test(clause)) continue
    const requested=/(?:写出|写明|注明|标明|写上|列出|保留|使用|包含|提及)\s*(.+?)(?:的)?(?:全称|全名)/u.exec(clause)
    const labeled=/(?:名称|全名|全称)\s*(?:必须|须|应)?(?:为|是|用|[:：])?\s*(.+)$/u.exec(clause)
    const value=requested?.[1]??labeled?.[1]
    if(!value) continue
    // 只有明示的字面名称才设为硬条件。“写出主办方全称”没有提供名称。
    for(const name of parts(value,true)) {
      const literal=quoted.exec(name)?.[1]
      if(literal?.trim()) names.add(literal)
      else if(/^[\p{L}\d·-]{3,48}$/u.test(name) && institution.test(name) && !/^(?:本|该|贵|某|所在|我们|主办|活动)/u.test(name))
        names.add(name)
    }
  }
  return [...names]
}

/** 只接受网关已核实的本轮问题。密集短句改用整段原文，避免只传前几条要求。 */
export function briefConstraints(question:string):BriefConstraints {
  if(question.length>4000) throw new RangeError('brief_too_long')
  const clauses=[...new Set(parts(question))]
  return Object.freeze({version:1,names:Object.freeze(requiredNames(clauses)),
    clauses:Object.freeze(clauses.length>20?[question]:clauses)})
}

// 与原消息摘要同时校验。断点仅保存条款和专名在该消息中的 UTF-16 区间，不另存整份原话。
export function constraintIndex(question:string,constraints:BriefConstraints) {
  const positions=(items:readonly string[])=>items.map(item=>{
    const from=question.indexOf(item)
    if(from<0 || !item) throw new Error('未能定位原文约束')
    return [from,from+item.length] as const
  })
  return {version:constraints.version,names:positions(constraints.names),clauses:positions(constraints.clauses)}
}

export type ConstraintIndex=ReturnType<typeof constraintIndex>

function extendedName(name:string,source:string,answer:string) {
  if(!name) return false
  for(let i=answer.indexOf(name);i>=0;i=answer.indexOf(name,i+name.length)) {
    const before=answer.slice(Math.max(0,i-40),i)
    const after=answer.slice(i+name.length,i+name.length+30)
    const prefix=/(?:全称|全名|主办方)(?:暂定)?[为是:：]\s*[“「"]?(?!由)([\p{L}]{1,18})$/u.exec(before)?.[1]
    const suffix=/^(?:文化|交流|服务|发展|教育|传媒|传播|阅读|推广|创意|科技|股份|有限|责任|(?<!^)与){0,6}(?:公司|协会|集团|基金会|中心|工作室|俱乐部)/u.exec(after)?.[0]
    if(prefix && !source.includes(prefix+name) || suffix && !source.includes(name+suffix)) return true
  }
  return false
}

// 用原有定点数解析器统一“二、两、2”。仅比较同一资源和单位，不推断总容量、场次或工时。
const resource='(?:志愿者|工作人员|讲师|主持人|教室|会议室|预算|经费|时长)'
const limit='(?:只有|仅有|仅|最多|至多|(?:不|不得|不能)超过|不高于|至少|不少于|不低于)'
const required=new RegExp('^'+limit+'$','u')
const measure=new RegExp('('+resource+')?('+limit+'|共|为|是|有)?([零一二三四五六七八九十百千两0-9.]{1,18})(名|位|人|间|元|小时|分钟)('+resource+')?','gu')

function quantities(text:string) {
  return [...text.replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu,'').matchAll(measure)].flatMap(([,left,qualifier,count,unit,right])=>{
    const value=parseScalar(count)
    if(!value || !left && !right || left && right) return []
    return [{key:(left??right)+unit.replace(/[位人]/u,'名'),qualifier,value:amount(value.quantity)}]
  })
}

function conflicts(source:string,claims:string[]) {
  const caps=quantities(source).filter(item=>required.test(item.qualifier))
  return claims.some(claim=>quantities(claim).some(actual=>caps.some(expected=>{
    if(expected.key!==actual.key) return false
    if(/至少|不少于|不低于/u.test(expected.qualifier))
      return !!actual.qualifier && !/至少|不少于|不低于/u.test(actual.qualifier) && actual.value<expected.value
    return actual.value>expected.value
  })))
}

function conditionConflict(source:string,claims:string[]) {
  const stagger=/(?<!不|不要求|不需要|无需|不必)(?:必须|须|只能|需要?|要求|严格)(?:分时|错时|错峰)|(?<!不)(?:不得|不能|禁止|不允许|不可)(?:同时|并行)(?:使用|开放|进行|开课|启用)/u
  const simultaneous=/(?:教室|会议室|两室|两间|两场|两个场地)(?:可以|可|允许|要)?(?:同时|同步|并行)(?:使用|开放|进行|开场|开课|启用|举办|运行|开展|$)|(?:同时|并行)(?:开放|启用|使用)(?:两|2)间(?:教室|会议室)/u
  return stagger.test(source) && claims.some(claim=>simultaneous.test(claim)) ||
    /主持人(?:只能|仅能|只有|仅有|最多)(?:到场|参加|出席|主持)?半天/u.test(source) &&
      claims.some(claim=>/主持人(?:到场|出席|参加|主持)?(?:全天|一整天|整天)/u.test(claim)) ||
    /(?<!不)(?:不得|不能|禁止|不允许|不可)(?:增派|增加|新增|增招)(?:人手|志愿者|人员)/u.test(source) &&
      claims.some(claim=>/(?:增派|增加|新增|增招)(?:[一二三四五六七八九十两\d]+[名位])?(?:人手|志愿者|人员)/u.test(claim))
}

function forbidden(source:string,answer:string) {
  for(const rule of source.matchAll(/(?<!不)(?:不要|不使用|不用|禁止|严禁|不得|不可|不允许|请勿)(?:使用|输出|写出|出现|提及|包含|用)?\s*(表格|代码块|[“「"]([^”」"]+)[”」"])/gu)) {
    if(rule[1]==='表格' && /^[ \t]*(?:\|[ \t]*)?:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?/mu.test(answer)) return true
    if(rule[1]==='代码块' && /^\s*(?:```|~~~)/mu.test(answer)) return true
    if(rule[2] && answer.includes(rule[2])) return true
  }
  return false
}

/** 独立语义核对以外的确定性检查。只返回去重的问题码，禁止把原话或草稿拼进诊断。 */
export function briefViolations(constraints:BriefConstraints,answer:string):string[] {
  const {names,clauses}=constraints
  const source=clauses.join('。')
  const issues:string[]=[]
  // 行内强调可能只包住专名或扩写部分。原文仍用于逐字核对，避免改动名称中的符号。
  const plain=answer.replace(/(\*{1,3}|_{1,3}|\x60{1,3})(.+?)\1/gu,'$2')
  if(names.some(name=>!answer.includes(name) && !plain.includes(name))) issues.push('missing_name')
  if(names.some(name=>extendedName(name,source,answer) || plain!==answer && extendedName(name,source,plain)))
    issues.push('invented_name')
  const compact=(s:string)=>s.normalize('NFKC').replace(/[\s*]/gu,'')
  const claims=answer.split(/[。！？；;\n]/u).flatMap(sentence=>{
    const claims:string[]=[]
    for(const part of parts(sentence).map(compact)) {
      // “如不可行再调整”仅限定备选。“这违反要求”则直接否定紧挨的上一项。
      if(/若|如果|假如|除非|一旦|假设|^(?:但)?如(?!何|下|上|此|期)/u.test(part) && !/主方案|首选/u.test(part)) break
      if(/^(?:这|此举|该做法|这样)?(?:会|将|显然)?(?:违反|违背|不符合|不可行|不能采用)/u.test(part)) claims.pop()
      if(!/(?:不|勿|无须|禁止|严禁|违反|违背|避免|排除|否决|超出)/u.test(part)) claims.push(part)
    }
    return claims
  })
  if(conflicts(compact(source),claims)) issues.push('quantity_conflict')
  if(conditionConflict(compact(source),claims)) issues.push('condition_conflict')
  if(forbidden(source,answer)) issues.push('forbidden_format')
  return issues
}
