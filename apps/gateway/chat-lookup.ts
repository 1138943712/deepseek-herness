import { digest } from './memory-store.ts'

export const outsideLookup = '只能查询当前会话最近两条生图记录。请回到对应会话或到“生图”面板核对原任务。'
export type ReportTarget = 'latest' | 'previous' | 'both' | 'clarify'
export type Ordinal = 1 | 2
export interface LookupPlan {
  target?: ReportTarget
  allowed: Ordinal[]
  notice?: string
}

/** 上一轮明确核实过的单项及同批另一项。只在本地用摘要比对，不持有历史序号或状态。 */
export interface LookupFocus { current: string; other?: string }
export const taskKey = (taskId:string) => digest('lookup',taskId)

export function followReference(text:string) {
  const value = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'').replace(/[!?.。]+$/u,'')
  if (/^(?:那|那么)?另(?:外)?一张(?:图)?(?:呢|怎么样了?|好了吗|的?进度(?:呢|如何)?|的?状态呢?)?$/u.test(value)) return 'other'
  if (/^(?:那|那么)?(?:它|这张图?|那张图?)?(?:现在|目前)?(?:好了吗|好了没|完成了吗|怎么样了|进度呢|进度如何|出来了吗|失败原因呢|再查一下|再查一次)$/u.test(value)) return 'current'
}

export function matchFocus(key:string,rows:readonly {taskId:string}[]): LookupPlan {
  const index = rows.findIndex(row=>taskKey(row.taskId)===key)
  if (index === 0) return {target:'latest',allowed:[1]}
  if (index === 1) return {target:'previous',allowed:[2]}
  return {allowed:[],notice:'上次查询的图片已不在当前会话最近两条记录中，请在“生图”面板核对原任务。'}
}

const previous = /倒数第[二2]|上[一1][条张幅]|较早(?:的)?(?:那|这|一|1)|早一点的|前一[张条]|第[二2][张条]/u
const latest = /最新(?!的?[两二2])|最近[一1][条张幅]|刚才那[张条]|刚刚那[张条]|较新(?:的)?(?:那|这|一|1)|最后[一1][张条]/u
const multiple = /(?<!第)[两二2](?:[条张幅]|个任务)|都(?:查|要|看|核实)|各自|分别|全部|所有/u
const exclude = /(?:不(?:需(?:要)?|用|要|必|想|是)?|别|禁止|排除|跳过)(?:再|去)?(?:查看|查询|查|看|核实|选)?(?:一下)?$/u
function excluded(question:string, target:RegExp) {
  return Array.from(question.matchAll(new RegExp(target,'gu'))).some(m=>exclude.test(question.slice(0,m.index)))
}
const conditional = /(?:如果|要是|若|有|只查|只看|仅查|仅看).{0,6}失败.{0,12}(?:原因|详情|核实|再查)/u
const overview = /(?:只|仅)(?:需|要|用)?(?:看|查|列出|列|显示|告诉我|给我)?.{0,5}(?:概览|列表|状态)|不(?:用|必|需|要)查详情/u

/** 只缩小本轮可查的序号，不主动触发任何工具。失败条件来自任务终态，不能从文案猜测。 */
export function lookupPlan(text: string, rows: readonly {failed?: boolean}[]): LookupPlan {
  const question = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
  const available = ([1,2] as const).filter(n=>n<=rows.length)
  if (!rows.length) return {allowed:[]}
  const noOlder = excluded(question,previous)
  const noNewer = excluded(question,latest)
  const older = previous.test(question) && !noOlder
  const newer = latest.test(question) && !noNewer
  const both = multiple.test(question)
  if (noOlder && noNewer) return {allowed:[],notice:'已排除这两条记录，没有其他可查询的图片。'}
  const onlyFailure = conditional.test(question) && !/(?:都|分别|各自).{0,8}(?:具体进度|详情|百分比)/u.test(question)
  // “最近两张里较早那张”只指第二条。没有指清时由模型根据返回的列表选择或澄清。
  const target = older && newer ? (both || /和|与|以及/u.test(question) ? 'both' : 'clarify')
    : older || noNewer ? 'previous' : newer || noOlder ? 'latest' : both ? 'both' : undefined
  if (target==='clarify') return {target,allowed:[],notice:'要查最新一条生图记录，还是上一条？'}
  const allowed = available.filter(n=>target==='previous' ? n===2 : target==='latest' ? n===1 : true)
  if (onlyFailure) return {target:target ?? 'both',allowed:allowed.filter(n=>rows[n-1].failed)}
  if (overview.test(question) && !/原因|为什么|百分比|具体进度/u.test(question)) {
    return {target:target ?? 'both',allowed:[]}
  }
  return {target,allowed}
}
