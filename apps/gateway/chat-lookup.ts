export type ReportTarget = 'latest' | 'previous' | 'both' | 'clarify'
export type Ordinal = 1 | 2
export interface LookupPlan {
  target?: ReportTarget
  allowed: Ordinal[]
  notice?: string
}

const previous = /倒数第[二2]|上[一1][条张幅]|较早(?:的)?(?:那|这|一|1)|早一点的|前一[张条]|第[二2][张条]/u
const latest = /最新|最近[一1][条张幅]|刚才那[张条]|刚刚那[张条]|较新(?:的)?(?:那|这|一|1)|最后[一1][张条]/u
const multiple = /[两二2][条张幅]|[两二2]个任务|都(?:查|要|看|核实)|各自|分别|全部|所有/u
const conditional = /(?:如果|要是|若|有|只查|只看|仅查|仅看).{0,6}失败.{0,12}(?:原因|详情|核实|再查)/u
const overview = /(?:只|仅)(?:需|要|用)?(?:看|查|列出|列|显示|告诉我|给我)?.{0,5}(?:概览|列表|状态)|不(?:用|必|需|要)查详情/u

/** 只缩小本轮可查的序号，不主动触发任何工具。失败条件来自任务终态，不能从文案猜测。 */
export function lookupPlan(text: string, rows: readonly {failed?: boolean}[]): LookupPlan {
  const question = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
  const available = ([1,2] as const).filter(n=>n<=rows.length)
  if (!rows.length) return {allowed:[]}
  if (/倒数第[三四五六七八九十3-9]|第[三四五六七八九十3-9][张条]|其他会话|另一个会话|上个会话/u.test(question)) {
    return {allowed:[],notice:'只能查询当前会话最近两条生图记录。更早的任务请到“生图”面板核对。'}
  }
  const older = previous.test(question)
  const newer = latest.test(question)
  const both = multiple.test(question)
  const onlyFailure = both && conditional.test(question) && !/(?:都|分别|各自).{0,8}(?:具体进度|详情|百分比)/u.test(question)
  // “最近两张里较早那张”只指第二条。没有指清时由模型根据返回的列表选择或澄清。
  const target = older && newer ? (both || /和|与|以及/u.test(question) ? 'both' : undefined)
    : older ? 'previous' : newer ? 'latest' : both ? 'both' : undefined
  if (onlyFailure) return {target:'both',allowed:available.filter(n=>rows[n-1].failed)}
  if (overview.test(question) && !/原因|为什么|百分比|具体进度/u.test(question)) {
    return {target:target ?? 'both',allowed:[]}
  }
  const allowed = available.filter(n=>target==='previous' ? n===2 : target==='latest' ? n===1 : true)
  return {target,allowed}
}
