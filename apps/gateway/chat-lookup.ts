export type ReportTarget = 'latest' | 'previous' | 'both' | 'clarify'
export type Ordinal = 1 | 2
export interface LookupPlan {
  target?: ReportTarget
  allowed: Ordinal[]
  notice?: string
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
  if (/倒数第[三四五六七八九十3-9]|第[三四五六七八九十3-9][张条]|其他会话|另一个会话|上个会话/u.test(question)) {
    return {allowed:[],notice:'只能查询当前会话最近两条生图记录。更早的任务请到“生图”面板核对。'}
  }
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
