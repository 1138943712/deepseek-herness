import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { ChatStep, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { followReference, lookupPolicy, requiresImageEvidence } from '../../packages/contracts/image-intent.ts'
import { MemoryKind, MemoryStatus, MemoryTopic as Topic } from '../../packages/contracts/memory-codes.ts'
import { ignoresMemory, preferenceContext, validateEdit, type Scope } from '../../packages/contracts/memory-rules.ts'
import type { Memory } from '../../packages/contracts/memory.ts'
import { type EventKey, memoryStore } from './memory-store.ts'
import { checkedCalls, defineQuery, readBatch, type Definition } from './read-tools.ts'

const topics = {
  order:Topic.Order, statistics:Topic.Statistics, format:Topic.Format,
  language:Topic.Language, length:Topic.Length, title:Topic.Title,
}
type Subject = keyof typeof topics
const all:Subject[]=['order','statistics','format','language','length','title']
export const preferenceList='list_personal_preferences'
export const preferenceDetail='get_preference'
export type PreferenceCall =
  | {id:string;name:typeof preferenceList;topic:Subject|'all'}
  | {id:string;name:typeof preferenceDetail;index:number}

export interface PreferenceAccess {
  topics:readonly (Subject|'all')[]
  indexes:readonly number[]
  supplied:readonly number[]
  inquiry:boolean
  report?:string
}

const topicNames={order:'清单顺序',statistics:'统计方式',format:'回答格式',language:'语言',length:'长短',title:'标题',all:'全部允许的相关主题'}
export function preferenceRegistry(access:PreferenceAccess):Definition<PreferenceCall>[] {
  if (access.topics.length) return [defineQuery<PreferenceCall,Subject|'all'>(preferenceList,
    '查询本人当前适用且尚未给出的偏好。'+access.topics.map(t=>t+' '+topicNames[t]).join('，')+'。每轮最多一次。',
    'topic',access.topics,(id,topic)=>({id,name:preferenceList,topic}),()=>0)]
  if (access.indexes.length) return [defineQuery<PreferenceCall,number>(preferenceDetail,
    '按本轮列表的序号核对一项偏好的规则、版本和适用范围。仅供本人本轮使用。',
    'index',access.indexes,(id,index)=>({id,name:preferenceDetail,index}),call=>call.name===preferenceDetail?call.index:0)]
  return []
}

export interface PreferenceTurn extends EventKey {text:string;scope?:Scope;selected?:string}

/** 网关只开放与当前工作有关的主题。模型决定是否补查，不能带入员工、范围或规则编号。 */
function allowedTopics(text:string,inquiry:boolean):Subject[] {
  if (inquiry) {
    const asked:Subject[]=[]
    if (/顺序|排列|排序|先列|先给|先看|怎么排/u.test(text)) asked.push('order')
    if (/统计|合计|计算/u.test(text)) asked.push('statistics')
    if (/格式|排版|表格|分点|markdown/iu.test(text)) asked.push('format')
    if (/语言|中文|英文|英语/u.test(text)) asked.push('language')
    if (/长短|篇幅|长度|详细|简短/u.test(text)) asked.push('length')
    if (/标题|命名|名字/u.test(text)) asked.push('title')
    return asked.length && !/所有|全部|其他/u.test(text) ? asked : all
  }
  const options:Subject[]=[]
  const rows=/整理|订单|清单|列表|明细|表格|数据|清点|归纳|排序|排列|列出|台账|报告|报表|汇报|周报|月报|日报|汇总|归类|汇编|销量|销售|一页|数字|账单|分组|报销|收支|小计/u.test(text)
  if (rows) options.push('order')
  if (rows || /算|统计|合计|总数|加起来|分析|比较|对比|对账|汇总|小计/u.test(text)) options.push('statistics')
  if (/标题|取名|命名|起名|商品名|题目|起个|拟个|拟一|文案/u.test(text)) options.push('title')
  if (/偏好|习惯|惯例|按.{0,6}(?:平时|以前|通常|之前|老样子)|写|答复|回复|邮件|通知|摘要|总结|排版/u.test(text)) {
    options.push('format','language','length')
  }
  return options
}

function preferencesPlan(turn:PreferenceTurn,known:readonly Memory[],available?:readonly number[]) {
  const {text}=turn
  if (turn.selected || followReference(text) || requiresImageEvidence(text,true) || lookupPolicy(text)!=='allowed'
    || /生图|出图|图片|照片|海报|背景|原图|主图|参考图|构图|画一|立刻画|插画|头像|图像|壁纸|生成.{0,20}图|图里|图中|这张图|那张图|画面|改图|看图/u.test(text)) return
  // 用户明确排除记忆或指出他人的偏好时，文本任务也不切换到图片权限。
  const context=preferenceContext(text,turn.scope)
  if (!context) {
    if (ignoresMemory(text)) return {inquiry:false,offered:[],eligible:[],context:undefined}
    return
  }
  const {inquiry}=context
  const subjects=allowedTopics(context.text,inquiry)
  if (!subjects.length) return
  const omitted=new Set([...context.overrides,...known.map(row=>row.topicCode)])
  const eligible=subjects.filter(name=>!omitted.has(topics[name]) && (!available || available.includes(topics[name])))
  const offered:(Subject|'all')[]=[...eligible]
  if (eligible.length>1) offered.push('all')
  return {inquiry,offered,eligible,context}
}

export async function remainingTopics(store:Pick<ReturnType<typeof memoryStore>,'availableTopics'>,
  turn:PreferenceTurn,known:readonly Memory[]) {
  if(!known.length) return
  const plan=preferencesPlan(turn,known)
  if(!plan?.context || plan.inquiry) return
  return store.availableTopics(plan.context.scope,plan.eligible.map(name=>topics[name]))
}

type PreferenceReader = Pick<ReturnType<typeof memoryStore>,'preferences'|'adopt'|'current'>
function present(row:Memory,index:number) {
  const scope=[row.platform,row.category,row.shop?'当前店铺':'',row.purpose,row.product?'当前商品':''].filter(Boolean).join(' · ') || '通用'
  return {index,topic:row.topic,source:'本人已生效偏好',scope,version:row.versionNo,rule:row.ruleText}
}

/** 仅在当前员工事务中调用。序号随本轮列表固定，工具结果只包含规范内容，绝不发送原话和内部标识。 */
export function preferenceQueries(turn:PreferenceTurn,known:readonly Memory[],available?:readonly number[],allowDetail=true) {
  const plan=preferencesPlan(turn,known,available)
  const ids=new Set<string>()
  const supplied=new Set<number>()
  let rows:Memory[]|undefined
  function report() {
    if (!plan?.inquiry || !rows || !supplied.size) return
    return rows.flatMap((row,i)=>{
      if (!supplied.has(i+1)) return []
      const item=present(row,i+1)
      return [item.topic+' · '+item.rule+'（'+item.scope+'，版本 '+item.version+'）']
    }).join('\n')
  }
  function access():PreferenceAccess|undefined {
    if (!plan) return
    return {
      topics:rows?[]:plan.offered,
      indexes:rows?.map((_,i)=>i+1).filter(index=>!supplied.has(index)) ?? [],
      supplied:[...supplied],inquiry:plan.inquiry,report:report(),
    }
  }
  async function run(store:PreferenceReader,batch:unknown,signal:AbortSignal) {
    const current=access()
    const calls=current && checkedCalls(preferenceRegistry(current),batch,ids)
    if (!plan?.context || !calls) throw Error('本轮未开放该偏好查询')
    const {scope,overrides}=plan.context
    const progress:ChatProgress[]=[]
    const messages=await readBatch(calls,ids,signal,async call=>{
      if (call.name===preferenceList) {
        const requested=call.topic==='all'?plan.eligible:[call.topic]
        rows=await store.preferences(scope,overrides,requested.map(key=>topics[key]),known)
        progress.push({kindCode:ChatStep.MemoryList,count:rows.length})
        const complete=allowDetail && rows.length===1 && !plan.inquiry && !/具体|详情|版本|适用范围|核对|依据/u.test(turn.text)
        if (complete) supplied.add(1)
        return {items:rows.map((row,i)=>complete?present(row,i+1):{index:i+1,topic:row.topic})}
      }
      const item=rows?.[call.index-1]
      if (!item) throw Error('偏好序号已失效')
      const same=(await store.current(item.memoryId)).some(row=>row.versionNo===item.versionNo &&
        row.kindCode===MemoryKind.Personal && row.statusCode===MemoryStatus.Active &&
        row.topicCode===item.topicCode && row.ruleText===item.ruleText && validateEdit(row.topicCode,row.ruleText)===row.ruleText)
      if (!same) throw Error('个人偏好已变更')
      supplied.add(call.index)
      progress.push({kindCode:ChatStep.MemoryDetail,index:call.index,found:true})
      return present(item,call.index)
    })
    let done:string|undefined
    if (plan.inquiry && !rows?.length) done='当前任务没有可用的个人偏好。'
    if (plan.inquiry && supplied.size===rows?.length && supplied.size) done=report()
    return {messages,progress,done,calls}
  }
  async function adopt(store:PreferenceReader,indexes:readonly number[],template:number) {
    if (!plan || plan.inquiry || !rows || !indexes.length) return
    if (indexes.length!==new Set(indexes).size || indexes.some(index=>!supplied.has(index))) {
      throw Error('使用了本轮未核实的偏好')
    }
    for (const index of indexes) await store.adopt(turn,rows[index-1],template)
  }
  const refs=()=>rows?.map(({memoryId,versionNo})=>({memoryId,versionNo})) ?? []
  return {access,run,adopt,refs,ruleAt:(index:number)=>supplied.has(index)?rows?.[index-1]:undefined}
}

export function preferenceReader(db:PoolClient,employee:string) {
  return memoryStore(db,employee,randomUUID())
}
