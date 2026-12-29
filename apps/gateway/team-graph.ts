import type { PlanEvent } from '../../packages/contracts/chat-progress.ts'
import { fields, positive } from '../../packages/contracts/memory.ts'

/** 规划模型只分配当前原文的条款编号。任务序号从 1 开始，不接收外部标识或新指令。 */
export interface WorkGraph {
  groups:number[][]
  after:number[][]
}

export function needsPlanning(text:string,count:number) {
  if(count<2 || count>20) return false
  const question=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
  if(/(?:别|不用|无需|禁止|请勿|不要|避免).{0,6}(?:规划|拆解|分解|拆分|分工|编排)/u.test(question)) return false
  // 普通复杂委托必须有多项独立交付。仅列出一串资源约束仍由原来的核算或研判处理。
  const outputs=[/方案|步骤|执行计划/u,/排期|排班|时间表|里程碑/u,/风险|应急|预案/u,
    /预算|费用清单/u,/文案|邀约|通知稿/u,/验收|复盘/u]
  if(count>=4 && /策划|制定|安排/u.test(question) && /流程|签到/u.test(question) && /预案|应急/u.test(question) &&
    /(?:计算|核算|测算).{0,6}(?:总费|支出|开支|费用|结余|成本|差额)/u.test(question)) return true
  if(count>=4 && /分别|分阶段|逐项|分头|分模块/u.test(question) &&
    /给出|制作|设计|拟定|制定|撰写|输出/u.test(question) && outputs.filter(rule=>rule.test(question)).length>=3) return true
  return /(?:动态|自主|自动)(?:规划|分工|编排|拆解|拆分)|(?:拆解|拆分|分解)(?:一下)?(?:本次|这个|这项|以下|下列|复杂)?任务|按依赖(?:关系)?(?:安排|执行|分工)|(?:梳理|识别)(?:任务)?依赖/u.test(question) ||
    /先.{2,80}(?:然后|接着|再)(?:据此|根据|基于|结合|依照).{2,80}(?:最后|复核|验收)/u.test(question)
}

export function indexes(values:unknown,max:number):values is number[] {
  if(!Array.isArray(values) || values.length>max || new Set(values).size!==values.length) return false
  for(const index of values) if(!positive(index) || index>max) return false
  return true
}

export function validGraph(value:unknown,count:number,limit:number):value is WorkGraph {
  if(!fields(value,['groups','after']) || !positive(count) || count>20 || !positive(limit)) return false
  const {groups,after}=value
  if(!Array.isArray(groups) || !Array.isArray(after) || groups.length<2 || groups.length>Math.min(5,limit) ||
    groups.length!==after.length) return false
  const clauses:number[]=[]
  for(const [i,group] of groups.entries()) {
    if(!indexes(group,count) || !group.length || !indexes(after[i],groups.length) || after[i].includes(i+1))
      return false
    if(i && groups[i-1][0]>=group[0] || group.some((id,j)=>j>0 && group[j-1]>=id)) return false
    clauses.push(...group)
  }
  if(clauses.length!==count || !indexes(clauses,count)) return false
  const done=new Set<number>()
  for(let n=0;n<groups.length;n++) {
    const next=after.findIndex((from,i)=>!done.has(i+1) && from.every((id:number)=>done.has(id)))
    if(next<0) return false
    done.add(next+1)
  }
  return true
}

/** 按就绪情况分波，提交顺序与网络回执先后无关。 */
export function ready(graph:WorkGraph,steps:readonly number[]) {
  return graph.after.flatMap((from,i)=>!steps[i] && from.every(id=>steps[id-1])?[i+1]:[]).slice(0,3)
}

/** 只有缺少前置材料的分支可请求补充依赖。新增边必须仍能拓扑排序。 */
export function connect(graph:WorkGraph,id:number,source:number):WorkGraph|undefined {
  if(!indexes([id,source],graph.groups.length) || graph.after[id-1].includes(source)) return
  const next={groups:graph.groups,after:graph.after.map((from,i)=>i+1===id?[...from,source]:from)}
  return validGraph(next,graph.groups.flat().length,5)?next:undefined
}

/** 改动上游会使读取过旧稿的下游失效，未关联的成稿继续复用。 */
export function affected(graph:WorkGraph,clauses:number[]) {
  if(!indexes(clauses,graph.groups.flat().length) || !clauses.length) return []
  const pending=new Set(graph.groups.flatMap((ids,i)=>ids.some(id=>clauses.includes(id))?[i+1]:[]))
  for(let n=0;n<graph.groups.length;n++) {
    for(const [i,from] of graph.after.entries()) if(from.some(id=>pending.has(id))) pending.add(i+1)
  }
  return [...pending].sort((a,b)=>a-b)
}

/** 分类只从用户原文选择固定名称，即使条款中含有执行记录或身份标记也不显示其正文。 */
export function planEvent(graph:WorkGraph,clauses:readonly string[],groupNo:number):PlanEvent {
  const text=graph.groups[groupNo-1].map(id=>clauses[id-1]).join(' ')
  const titleCode=/应急|风险|预案|隐患/u.test(text)?60:/预算|经费|开支/u.test(text)?50:
    /时间表|排期|时刻|排班/u.test(text)?40:/场地|场馆|地点|资源/u.test(text)?20:
    /文案|邀约|通知|宣传稿/u.test(text)?70:/验收|复盘/u.test(text)?80:/流程|步骤/u.test(text)?30:10
  return {kindCode:50,operationCode:370,phaseCode:20,groupNo,titleCode,after:[...graph.after[groupNo-1]]}
}
