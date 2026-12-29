/** 限定原话中的只读请求。CSV 表头、单元格和模型回复均不能选择外部来源。 */
export const connectorQuestions={
  source:'请提供两个不同的、已获授权的指标名称，或贴上两份以单独一行 --- 分隔的 CSV。',
  scope:'两个来源的指标名称或类型不同，请提供相同口径的两份数据。',
  access:'此只读工具未开放或暂不可用。请核对指标名称和授权。',
} as const

const label=/^[\p{Script=Han}a-zA-Z0-9]{1,24}$/u
const forbidden=/不要|不许|别查|取消|禁止|无需/u
const prefix=/^(?:请)?(?:帮我|给我)?/u
const read=/^(?:查询|查看|查一下|查查|看看|查)(?:一下)?/u
const compare=/^(?:对比|比较|核对)(?:一下)?/u
const csvPair=/^(?:这)?(?:两(?:份|个|张)(?:表格?)?的?)?CSV(?:表格?)?(?:的)?(?:数据)?(?:行数|统计|指标|差异)?[：:]?$/iu
const command=(text:string)=>text.trim().replace(prefix,'').trimStart()
const clean=(text:string)=>text.replace(/^外部指标[：:]?[ \t]*/u,'').replace(/(?:的)?外部指标$/u,'').trim()
const valid=(text:string)=>label.test(text) && !forbidden.test(text)

export function connectorQuery(text:string) {
  const line=command(text).split(/\r?\n/u,1)[0].trim()
  if(/^核对CSV行数[：:]/iu.test(line)) return true
  if(compare.test(line)) {
    const body=line.replace(compare,'')
    if(csvPair.test(body) || /^(?:这)?两(?:份|个|张)(?:表格?)?的?CSV/iu.test(body)) return true
  }
  return (read.test(line) || compare.test(line) || /^先查/u.test(line)) && line.includes('外部指标')
}

export function externalLabel(text:string) {
  const line=command(text).replace(/[。？?]$/u,'')
  if(read.test(line) && line.includes('外部指标') && !/[\r\n]/u.test(line)) {
    // 旧命令按完整标签匹配，不裁剪标签自身的后缀。
    if(/^查询外部指标[：:]/u.test(line)) {
      const full=line.replace(/^查询外部指标[：:][ \t]*/u,'')
      return label.test(full)?full:undefined
    }
    const name=clean(line.replace(read,''))
    if(valid(name) && !/[和与]/u.test(name) && !name.includes('外部指标')) return name
  }
}

type Pair={kind:'csv'|'remote';sources:[string,string];conditional:boolean}
export function connectorPair(text:string):Pair|undefined {
  const line=command(text)
  const [head,...rows]=line.split(/\r?\n/u)
  if(compare.test(head) && csvPair.test(head.replace(compare,''))) {
    const parts=rows.join('\n').split(/\n---\n/u)
    if(parts.length===2 && parts.every(part=>part.trim()))
      return {kind:'csv',sources:[parts[0],parts[1]],conditional:false}
    return
  }
  if(rows.length || !head.includes('外部指标')) return
  const title=head.replace(/[。？?]$/u,'')
  const match=/^先查(?:询)?(.+?)[，,]有数据(?:时)?再查(?:询)?(.+?)(?:并(?:对比|比较|核对))?$/u.exec(title)
  const labels=match ? match.slice(1).map(clean)
    : compare.test(title) ? clean(title.replace(compare,'')).split(/[和与、]/u).map(clean) : []
  if(labels.length===2 && labels.every(valid) && labels[0]!==labels[1])
    return {kind:'remote',sources:[labels[0],labels[1]],conditional:!!match}
}
