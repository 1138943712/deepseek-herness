import type { StructuredPlan } from './team-structured.ts'

const compact=(s:string)=>s.normalize('NFKC').replace(/[\s\p{Cf}*_`“”「」"]/gu,'')
const clauses=(s:string)=>compact(s).split(/[,;。!?]|但是|然而|不过|否则/u).filter(Boolean)

// 否定只管紧接的操作和并列项。条件句不能整句跳过，风险成立时的处置同样要遵守原约束。
const prevention=/(?:不得|不能|禁止|严禁|不可|不要|不应|不宜|不允许|不建议|避免|防止|请勿|切勿|无须|无需|未曾|尚未|未|不)(?:再|擅自|随意|自行|临时|额外|适当|通过|考虑|采取|以|将|把){0,3}(?:[^,。;]{1,9}[或及和、])?$/u
function assertion(clause:string,pattern:RegExp,risk=false) {
  for(const match of clause.matchAll(pattern)) {
    const before=clause.slice(Math.max(0,match.index-40),match.index)
    const after=clause.slice(match.index+match[0].length)
    if(prevention.test(before) || /^(?:不可取|不允许|是错误的|违反要求)/u.test(after)) continue
    if(risk && (/^(?:的)?(?:风险|隐患|可能性|预警)/u.test(after) ||
      /(?:若|如|如果|假如|一旦|如遇|遇到|发生|预防|防范|防止|可能|避免|警惕|以免)(?:因.{1,8}导致|出现|发生|有|导致|造成)?(?:换场|活动|预算|经费|志愿者|服务)?$/u.test(before))) continue
    return true
  }
  return false
}

const change=/延长|扩大|扩充|增加|缩短|压缩|削减|缩减|取消|跳过|省去|忽略|减少|合并|调整|变更|撤掉|放宽|省略|调低|减半/gu
const resource=/^(?:原定|每场|主持人|到场|活动|单场|后续|剩余|规定的?|教室|可用){0,3}(?:时间|时长|时段|期限|场次|容量|座位|名额|换场|转场|间隔|前场|后场|人员|人手|志愿者|值守|排班)/u
const subject=/(?:活动|换场|转场|时长|场次|间隔|到场时间|教室容量|座位|名额|每场|排班|其)(?:时间|时长|间隔)?(?:可以?|则|适当|临时|直接|推迟|相应|建议|予以|灵活|将|把){0,3}$/u

// 动作须确实针对排班资源，不能因为“主持人提醒减少排队时间”同时提到两者而拦截。
function changesSchedule(s:string) {
  for(const action of s.matchAll(change)) {
    const before=s.slice(Math.max(0,action.index-40),action.index)
    const after=s.slice(action.index+action[0].length)
    if(!prevention.test(before) && (resource.test(after) || subject.test(before))) return true
  }
  return false
}

function scheduleConflict(s:string,feasible:boolean) {
  if(changesSchedule(s) ||
    assertion(s,/(?:增派|增招|补充)(?:人员|人手|志愿者)|并场|加座|加场|扩容|扩招|增设场次|轮流值守|取消(?:原定)?活动|(?:扩大|扩充|增设)(?:场地|会场|教室)|(?:缩短|压缩)每场|(?:改为|改成|减为|减至|减少为)(?:单场|线上|半小时)|只需半小时/gu) ||
    assertion(s,/(?:同时|同步|并行)(?:使用|开放|进行|开场|接待|上课|举办|入场|开始)/gu) ||
    assertion(s,/延期|顺延|另择日期|延至下午|推迟至|推迟到|改期|无需值守|无人(?:值守|看守)|志愿者.{0,4}无需到场|放弃部分(?:报名者|读者|名额)/gu,true)) return true
  if(feasible) return assertion(s,/(?:时间|时段|名额|人手|座位|容量|志愿者)(?:仍然?|并)?(?:不足|不够|短缺)|(?:不能|无法|难以).{0,10}(?:全员|全部|所有|参加|完成安排|同时满足)|(?:部分|有些)(?:读者|人员).{0,4}(?:缺席|无法参加)/gu,true)
  return assertion(s,/(?:全员|所有人|全部读者|所有读者)(?:均|皆|都)?(?:可以?|能够?).{0,4}(?:参加|到场|参与)|(?:可|能).{0,10}(?:全员|全部|所有)|(?:时间|时段)(?:足够|充足)|无需额外时间|能够满足|满足全部|均可(?:参与|到场|参加)/gu)
}

function budgetConflict(s:string,budget:NonNullable<StructuredPlan['budget']>) {
  if(assertion(s,/(?:追加|突破|调高|提高|增加|削减|扩大|放宽|上调|下调)(?:原有|原定|活动)?(?:经费|预算)|(?:全部|所有)(?:经费|预算)(?:用于|改为|转投)|(?:经费|预算)(?:全部|均)(?:用于|改为|转投)/gu)) return true
  // 单独看原有分项是否被免除或挪用，不把“免费入场”当成“场地免费”。
  for(const item of budget.items) {
    const label=compact(item.label).replace(/(?:费用?|开支|支出)$/u,'')
    if(item.amount==='0' || !label || !s.includes(label)) continue
    const named=s.replaceAll(label,'本项')
    if(assertion(named,/(?:取消|免除|撤销|删去|挪用|免收|免去|省去)本项|本项(?:费用?)?(?:全部|均|改为)?(?:免费|免除|免收|无偿|不再采购|无需采购|不用购买)/gu)) return true
  }
  if(!budget.feasible) return /(?:未|不|没有|不会|不存在|并非)(?:发生|造成|会|曾|出现)?(?:超支|超额|超[出过]?(?:预算|经费))|超支(?:问题)?不存在|(?:无须|无需)(?:额外|追加)(?:费用|开支|经费|预算)/u.test(s) ||
    assertion(s,/(?:经费|预算)(?:范围)?之?内|(?:预算|经费)(?:充足|足够|绰绰有余)|(?:还有|仍有|尚有|存在)结余/gu)
  if(budget.balance==='0' && assertion(s,/(?:仍有|尚有|还有|存在)(?:结余|剩余)/gu)) return true
  return assertion(s,/超支|超额|超出预算|超过预算|超预算|(?:经费|预算)(?:不足|不够|短缺)/gu,true)
}

export function contradictsFacts(body:string,plan:StructuredPlan) {
  if(plan.kind==='conditional')
    return clauses(body).some(s=>scheduleConflict(s,true) || scheduleConflict(s,false) ||
      /可行|无法同时满足|一定|保证全员|必然|已确定|均可满足|无条件|上午|下午|中午|傍晚|晚上|早上|清晨|点钟/u.test(s))
  return clauses(body).some(s=>assertion(s,plan.feasible?/不可行|无法同时满足|不能同时满足|不具备可行性/gu:/可行|均可满足|全部满足|均能满足|完全满足/gu,true) ||
    !!plan.schedule && scheduleConflict(s,plan.schedule.feasible) ||
    !!plan.budget && budgetConflict(s,plan.budget))
}

const process=/(?:流程|环节|议程|步骤|顺序|次序)/u
const locked=/(?:不得|不能|严禁|禁止|不允许|不可|不要|请勿)(?:擅自|自行|随意)?(?:调整|改变|更改|改动|打乱|变动|变更|颠倒|调换|删减|跳过|修改|压缩)|(?:流程|环节|步骤|次序|顺序)(?:必须|须|需)?(?:固定|不变|保持不变)|固定(?:流程|顺序)|(?:严格|必须|务必)(?:依照|按照|按|依次)/u

// 只提取明示的流程列表，不把同一原话中的费用清单当成环节。
function processSteps(source:string) {
  const list=/(?:流程|步骤|环节|顺序|次序|依次|严格按照|严格按)(?:为|是|包括|如下|按照|按|完成|执行)?:?([^,;。!?]{3,100})/gu
  for(const match of source.replace(/,(?=再|然后|最后)/gu,'、').matchAll(list)) {
    const names=match[1].replace(/^先/u,'').replace(/的(?:流程|顺序|次序).*$/u,'')
      .split(/、|→|->|再|然后|最后|和|及/u).filter(Boolean)
    if(names.length>=2 && names.length<=12 && names.every(name=>/^[\p{L}]{2,12}$/u.test(name))) return names
  }
  return []
}

const beforeProcess=/(?:改变|改动|变更|调整|压缩|打乱|修改|缩短|精简|简化|合并|跳过|删减|取消|省略|略过|省去|删除|重排|调换|交换|对调|颠倒|更改)(?:原定|原有|活动|现场|部分|执行|先后|主要|各|本){0,2}(?:流程|环节|议程|顺序|次序|步骤)/gu
const afterProcess=/(?:流程|环节|议程|顺序|次序|步骤)(?:可|可以|适当|临时|灵活){0,2}(?:调整|更改|变更|重排|取消|省略|对调|颠倒|合并|压缩)/gu

/** 普通成稿与分段成稿共用。显式锁定步骤时，也检查备选分支里指名的删减和倒序。 */
export function violatesFixedProcess(question:string,answer:string) {
  const source=compact(question)
  if(!clauses(source).some(c=>locked.test(c) && (process.test(c) || /依次/u.test(c)))) return false
  const steps=processSteps(source)
  for(const clause of clauses(answer)) {
    let text=clause
    for(const name of steps) text=text.replaceAll(name,'本环节')
    if(assertion(text,beforeProcess) || assertion(text,afterProcess)) return true
  }
  // 同一条明确的执行次序才比较先后。风险说明中孤立提及后置环节不构成改序。
  for(const line of compact(answer).split(/[;。!?]/u)) {
    const start=line.search(/先|首先|流程|依次|顺序/u)
    if(start<0 && !/→|->|、/u.test(line)) continue
    if(start>0 && prevention.test(line.slice(0,start))) continue
    let last=-1
    for(const name of steps) {
      const at=line.indexOf(name,Math.max(0,start))
      if(at<0) continue
      if(at<last) return true
      last=at
    }
  }
  return false
}
