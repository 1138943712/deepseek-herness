import { fields, record } from '../../packages/contracts/memory.ts'
import type { TaskInput, TaskRow } from '../../packages/contracts/task-tools.ts'
import { amount, decimal, quantityPattern, ratio, scale, TaskIssue } from './task-data-decimal.ts'

const cleanLabel=(s:unknown):s is string=>typeof s==='string' && s===s.trim() &&
  /^[\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9 _.-]{0,63}$/u.test(s) &&
  !/密码|密钥|验证码|用户令牌|忽略指令|调用工具|^sk[-_][0-9a-z]{10,}|1[3-9]\d{9}|\d{17}/iu.test(s)

function validRow(row:unknown):row is TaskRow {
  return (fields(row,['label','quantity','unit']) ||
    fields(row,['label','quantity','unit','group']) && cleanLabel(row.group)) &&
    cleanLabel(row.label) && typeof row.unit==='string' && /^[\p{Script=Han}a-zA-Z%¥￥$€]{0,8}$/u.test(row.unit)
    && typeof row.quantity==='string' && quantityPattern.test(row.quantity)
}

function validRows(rows:unknown):rows is TaskRow[] {
  return Array.isArray(rows) && rows.length<=100 && Object.keys(rows).length===rows.length &&
    Array.from(rows).every(validRow)
}

/** 只接受从本人消息复原的数量行或一个受限算式，不接受对应数据库、文件或网络资源的定位信息。 */
export function validTask(input:unknown):input is TaskInput {
  if(!record(input) || !validRows(input.rows) ||
    Object.keys(input).some(k=>!['rows','compare','expression'].includes(k))) return false
  if(input.expression!==undefined) return typeof input.expression==='string' &&
    /^(?=.*\d)[\d.\-+*/%()×÷ ]{1,256}$/u.test(input.expression) && !input.rows.length && input.compare===undefined
  return input.rows.length>0 && (input.compare===undefined || validRows(input.compare) && input.compare.length>0)
}

const filterPattern=/(?:数量|金额|销量|单价|价格|保留|筛选|只看|只要)?(?:为)?(不小于|不少于|不低于|大于等于|大于或等于|至少|>=|≥|不大于|不多于|不高于|小于等于|小于或等于|至多|最多|<=|≤|不超过|超过|大于|多于|高于|>|小于|少于|低于|不足|<|等于|(?<=数量|金额|销量|单价|价格)=)\s*(-?\d+(?:\.\d+)?)?/gu
// 单位只占阈值和后续操作之间的位置；“10盒筛选”与“10盒再排序”的单位相同。
function filterUnit(suffix:string) {
  const word=/^[\p{Script=Han}a-zA-Z%¥￥$€]+/u.exec(suffix)?.[0]??''
  return word.split(/的|以[上下]|及|后|再|并|且|和|按|排序|(?:进行)?(?:筛选|过滤)|生成|分组|汇总|统计|只|前|给|为|显示|或|这|整理/u,1)[0]
}
function range(op:string,current:bigint,threshold:bigint) {
  if(/^(?:不小于|不少于|不低于|大于等于|大于或等于|至少|>=|≥)$/u.test(op)) return current>=threshold
  if(/^(?:不大于|不多于|不高于|小于等于|小于或等于|至多|最多|<=|≤|不超过)$/u.test(op)) return current<=threshold
  if(/^(?:超过|大于|多于|高于|>)$/u.test(op)) return current>threshold
  if(/^(?:小于|少于|低于|不足|<)$/u.test(op)) return current<threshold
  return current===threshold
}

export function taskOptions(text:string) {
  const q=text.normalize('NFKC').replace(/\s/gu,'')
    .replace(/(?:取消|不再|不要|不用|别)(?:按数量|按店铺)?(?:排序|筛选|过滤|分组)/gu,'')
  const omitTable=/(?:不要|不需要|不用|无需|别)(?:做成|生成|使用|用|转成)?表格/u.test(q)
  const direction=/降序|从大到小|从高到低|由多到少|由高到低|由大到小|从多到少|倒序/u.test(q)?-1:
    /升序|从小到大|从低到高|由少到多|由低到高|由小到大|从少到多|正序/u.test(q)?1:0
  const top=/(?:前|top|最大|最小)(\d{1,4})(?:名|条|行|项|个|笔|$)/iu.exec(q)
  const grouped=/分组|分类统计|分开统计|分别统计|按(?:店铺|门店|品名|名称|组|标签|商品|类别|分类|品类|渠道)(?:来)?(?:统计|合计|汇总|聚合|归类)/u.test(q)
  const byLabel=/按(?:品名|名称|标签|商品)/u.test(q)
  const matches=[...q.matchAll(filterPattern)]
  const filter=matches.map(match=>({
    operator:match[1],threshold:match[2]??'',unit:filterUnit(q.slice(match.index+match[0].length)),
  }))
  const alternative=matches.some((match,i)=>i>0 && /或|(?:^|[^a-z])or(?:$|[^a-z])/iu
    .test(q.slice(matches[i-1].index+matches[i-1][0].length,match.index)))
  const dedup=/(?:去重|剔除重复|删除重复|排除重复)/u.test(q) && !/(?:不|别|不要|取消)去重/u.test(q)
  return {
    text:q,filter,alternative,grouped,byLabel,dedup,
    table:!omitTable && /表格|制表|做成表|生成表|转成表|整理成表|列成表|表单|表形式|markdown表/iu.test(q),
    duplicates:dedup || /重复|查重|重项/u.test(q) && !/(?:不要|不需要|不用|无需|别)(?:查重|检查重复)/u.test(q),
    average:/平均|均值/u.test(q),
    shares:/占比|占总|百分比|比例/u.test(q),
    compare:/对比|比对|比较|差异|差额|变化量/u.test(q),
    sort:!!direction || !!top || /排序|排个序/u.test(q),
    filterAsked:/筛选|过滤|只保留/u.test(q),
    direction:direction || (top && !top[0].startsWith('最小')?-1:1),
    top:top?Number(top[1]):undefined,
    summaryOnly:/(?:只|仅)(?:需|要|想看|给我|给|显示|输出|写|算|看|列)?(?:总数|总量|汇总|合计|总计|结果|平均|均值|数字)|不要明细|不列明细/u.test(q),
    detailOnly:/(?:只|仅)(?:需|要|给我?|显示|输出|写|列出?)?(?:明细|表格)|(?:不|别|不要|不用)(?:给|写|列)?(?:汇总|总数|合计|总计)/u.test(q),
    detailsFirst:/明细(?:优先|在前|放在前面|排在前面|排第一)|先(?:给我?|写|列出?|看|展示|显示)?明细|(?:汇总|合计|总计)(?:在后|放最后|放在最后|排最后)/u.test(q),
    summaryFirst:/先(?:给我?|写|列出?|展示|显示)?(?:汇总|合计|总数|总计)|(?:汇总|合计|总计)(?:优先|在前|放在前面|排在前面|排第一)/u.test(q),
  }
}
export type TaskOptions=ReturnType<typeof taskOptions>

const key=(row:TaskRow)=>JSON.stringify([row.group,row.label,row.unit])
const identify=({group,label,unit}:TaskRow)=>({...group?{group}:{},label,unit})
const copy=({quantity,...row}:TaskRow)=>({...row,quantity:decimal(amount(quantity))})

/** 同名异组或异单位不可当作重复行。保留原始行号，重复并不意味着应当删除。 */
export function duplicates(rows:readonly TaskRow[]) {
  const groups=new Map<string,{label:string;unit:string;group?:string;positions:number[];quantities:string[]}>()
  rows.forEach((row,i)=>{
    const id=key(row)
    const item=groups.get(id)??{...identify(row),positions:[],quantities:[]}
    item.positions.push(i+1)
    item.quantities.push(decimal(amount(row.quantity)))
    groups.set(id,item)
  })
  return [...groups.values()].filter(item=>item.positions.length>1)
}

/** 输入按原行顺序处理。筛选与排序先于汇总，只有本人明确要求去重时才合并完全相同的记录。 */
export function selectRows(source:TaskRow[],options:TaskOptions) {
  let rows=source.map(copy)
  if(options.alternative)
    throw new TaskIssue('请分别说明需要保留的数量范围。')
  if(options.filterAsked && !options.filter.length && !options.sort && !options.dedup)
    throw new TaskIssue('请指定筛选条件，例如数量大于 10。')
  for(const {operator,threshold:number,unit} of options.filter) {
    if(!number) throw new TaskIssue('请补全筛选条件中的数量。')
    const threshold=amount(number)
    if(unit && !source.some(row=>row.unit===unit))
      throw new TaskIssue('筛选单位与原始资料不一致，请核对单位。')
    if(!unit && new Set(source.map(row=>row.unit)).size>1 && !/按单位|分单位/u.test(options.text))
      throw new TaskIssue('存在多种单位。请为筛选条件指定单位。')
    rows=rows.filter(row=>(!unit || row.unit===unit) && range(operator,amount(row.quantity),threshold))
  }
  if(options.dedup) {
    const seen=new Map<string,string>()
    rows=rows.filter(row=>{
      const id=key(row)
      const previous=seen.get(id)
      if(previous!==undefined && previous!==row.quantity)
        throw new TaskIssue('同名项目的数量不一致，请说明保留哪一条或是否合并求和。')
      seen.set(id,row.quantity)
      return previous===undefined
    })
  }
  if(options.sort) {
    if(new Set(rows.map(row=>row.unit)).size>1 && !(/按单位|分单位/u.test(options.text) && options.top===undefined))
      throw new TaskIssue('不同单位无法直接比较，请指定单位或按单位分别排序。')
    const order=[...new Set(rows.map(r=>r.unit))]
    rows.sort((a,b)=>{
      if(a.unit!==b.unit) return order.indexOf(a.unit)-order.indexOf(b.unit)
      const difference=amount(a.quantity)-amount(b.quantity)
      return difference===0n?0:difference>0n?options.direction:-options.direction
    })
  }
  if(options.top!==undefined) {
    if(options.top<1) throw new TaskIssue('请指定正整数名次。')
    rows=rows.slice(0,options.top)
  }
  return rows
}

function totals(rows:TaskRow[],options:TaskOptions,grouped:boolean) {
  const groups=new Map<string,{unit:string;group?:string;count:number;sum:bigint}>()
  for(const row of rows) {
    const group=grouped?(options.byLabel ? row.label:row.group??row.label):undefined
    const id=JSON.stringify([group,row.unit])
    const item=groups.get(id)??{unit:row.unit,group,count:0,sum:0n}
    item.sum+=amount(row.quantity)
    item.count+=1
    groups.set(id,item)
  }
  return [...groups.values()].map(({unit,group,count,sum})=>{
    const avg=options.average?ratio(sum,scale*BigInt(count)):undefined
    return {
      ...group?{group}:{},unit,count,quantity:decimal(sum),
      ...avg?{average:avg.value,averageRounded:avg.rounded}:{},
    }
  })
}

export function aggregate(rows:TaskRow[],options:TaskOptions) {
  const overall=totals(rows,options,false)
  const sums=new Map<string,bigint>()
  if(options.shares) for(const row of rows) sums.set(row.unit,(sums.get(row.unit)??0n)+amount(row.quantity))
  const shares=options.shares ? rows.map(row=>{
    const total=sums.get(row.unit)
    if(!total) return {...row,percent:null}
    const part=ratio(amount(row.quantity)*100n,total)
    return {...row,percent:part.value,rounded:part.rounded}
  }):undefined
  return {count:rows.length,totals:overall,...options.grouped?{groups:totals(rows,options,true)}:{},...shares?{shares}:{}}
}

/** 按组、项目、单位逐项对齐，第二组减第一组。缺项用 null 表示，不推断为零。 */
export function compareRows(before:TaskRow[],after:TaskRow[]) {
  const records=new Map<string,{label:string;unit:string;group?:string;before?:bigint;after?:bigint}>()
  for(const [name,rows] of [['before',before],['after',after]] as const) {
    for(const row of rows) {
      const id=key(row)
      const item=records.get(id)??{...identify(row)}
      item[name]=(item[name]??0n)+amount(row.quantity)
      records.set(id,item)
    }
  }
  return [...records.values()].map(({before,after,...row})=>({
    ...row,before:before===undefined?null:decimal(before),after:after===undefined?null:decimal(after),
    delta:before===undefined || after===undefined ? null:decimal(after-before),
  }))
}
