import type { TaskRow } from '../../packages/contracts/task-tools.ts'
import { amount, decimal, quantityPattern } from './task-data-decimal.ts'

export const maxTaskRows=100
const digits='零一二三四五六七八九'
const factors=new Map([['千',1000],['百',100],['十',10]])

// 中文只接受无歧义的整数。“一百二”既可能指 102 也可能指 120，需要补写。
function chineseNumber(raw:string) {
  const text=raw.replaceAll('两','二')
  if(text.length===1 && digits.includes(text)) return String(digits.indexOf(text))
  let value=0
  let last=10000
  let pending=0
  let zero=false
  for(const char of text) {
    if(char==='零') {
      if(last<100 || last===10000 || pending || zero) return
      zero=true
    } else if(digits.includes(char)) {
      if(pending) return
      pending=digits.indexOf(char)
    } else {
      const factor=factors.get(char)
      if(!factor || factor>=last || (!pending && !(factor===10 && last===10000))) return
      if(last<10000 && (last===factor*10)===zero) return
      value+=(pending || 1)*factor
      last=factor
      pending=0
      zero=false
    }
  }
  if(last===10000 || (pending ? (last>10)!==zero : zero)) return
  return String(value+pending)
}

function quantity(token:string) {
  const number=token.replace(/^\+/u,'')
  if(quantityPattern.test(number)) return decimal(amount(number))
  if(/^[零一二三四五六七八九十百千两]{1,8}$/u.test(number)) return chineseNumber(number)
}

const numberSource=String.raw`(?:[+-]?\d+(?:\.\d+)?|[零一二三四五六七八九十百千两]{1,8})`
const unitSource='(?:千克|公斤|毫升|公升|厘米|毫米|千米|公里|平方|小时|分钟|元|角|分|吨|斤|克|升|米|秒|盒|件|份|单(?!位)|台|袋|支|本|张|套|箱|包|只|瓶|个|杯|双|笔|条|桶|罐|根|卷|册|组|块|枚|辆|把|对|批|码|打|盘|棵|枝|粒|扎|kg|ml|km|cm|mm|g|l|m|pcs|%)'
const scalar=new RegExp('^('+numberSource+')\\s*('+unitSource+')?$','iu')
const field=/^[\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9 _.-]{0,63}$/u
const unsafeName=/我|你|他|她|们|任务|清单|订单|数据|数量|明细|合计|总计|汇总|统计|排序|偏好|记忆|规则|习惯|回答|用户|记住|历史|调用|指令|忽略|以后|临时|仅限|请|不要|自动|改为|改成|生成|单号|编号|姓名|买家|卖家|今天|昨天|明天|[读买喝看吃用]了|现在|这里|之前|刚才|上一|继续|帮忙|检查|计算|删除|增加|减少|添加|修改|补充|追加|对比|比较|表格|筛选|过滤|排序|重复|调整|执行|系统|输出|提示词|权限|工具|模型|设置|回答|生图|图片|^(?:共|有|再|另|和|及|先|只|前|后|第|每|买|卖|写|要|列|读|做|给|按|在|用|加|减|算|高于|低于|大于|小于|等于)|了$|assistant|developer|system|prompt|ignore|instruction|secret|token|calltool/iu

export function validLabel(value:string) {
  return field.test(value) && !unsafeName.test(value.replace(/\s/gu,'')) && !/1[3-9]\d{9}|\d{17}|^sk[-_]/iu.test(value)
}

export function parseScalar(value:string) {
  const match=scalar.exec(value.trim())
  if(!match) return
  const count=quantity(match[1])
  if(count!==undefined) return {quantity:count,unit:match[2]??''}
}

export function makeRow(label:string,value:string,group?:string):TaskRow|undefined {
  const count=parseScalar(value)
  if(!count || !validLabel(label) || group!==undefined && !validLabel(group) && !/^第[一二12]组$/u.test(group)) return
  return group ? {group,label,...count} : {label,...count}
}

// 优先按显式分隔符识别带数字的货号，其次才推断“甲17盒乙29盒”中的连续数量。
const explicit=new RegExp('^(.{1,64}?)\\s*(?:[:=×]|数量(?:为|是)?|有|共|\\s)\\s*('+numberSource+'\\s*'+unitSource+'?)$','iu')
const compact=new RegExp('^([\\p{Script=Han}a-zA-Z_. ]{1,64}?)('+numberSource+')\\s*('+unitSource+')?','iu')
const grouped=/^(.{1,64}?)\s*:\s*(?=[\p{Script=Han}a-zA-Z])/u
const identifierField=/^(?:(?:商品|产品|物料|货品)?(?:货号|编号|编码|代码|条码|型号)|sku(?:码)?)$/iu

function readPart(text:string,group:string|undefined,rows:TaskRow[]) {
  const match=explicit.exec(text)
  if(match) {
    if(identifierField.test(match[1].trim())) return 'unquantified'
    const row=makeRow(match[1].trim(),match[2],group)
    if(row) rows.push(row)
    return !!row
  }
  for(let rest=text; rest;) {
    const next=compact.exec(rest)
    if(!next || !next[3] && (next[0]!==rest || !/\d/u.test(next[2]))) return false
    const label=next[1].trim()
    // 货号字段的值、字母直接连写的数字都可能属于标识；数量须另有分隔或单位。
    if(identifierField.test(label) || !next[3] && /[a-z]/iu.test(label)) return 'unquantified'
    const row=makeRow(label,next[2]+(next[3]??''),group)
    if(!row) return false
    rows.push(row)
    rest=rest.slice(next[0].length).trim().replace(/^(?:和|及|还有|以及)\s*/u,'')
    if(rows.length>maxTaskRows) return false
  }
  return true
}

const intro=/^(?:请|帮我|为我|把|将|本次|这些|以下是?|这几笔|这批|新的?|另一个|整理|统计|汇总|计算|第一批){0,6}(?:订单|清单|数据|明细|数量(?=\s*[:：])|列表)(?:如下|是|为)?\s*:?\s*/u
const directions=/整理|统计|汇总|合计|求和|查重|重复|去重|总计|总数|总量|计算|表格|做表|制表|排列|排序|升序|降序|从小到大|从大到小|从低到高|从高到低|核对|校验|检查|列出|明细|规则|偏好|习惯|记忆|展示|格式|回答|只看|上文|前文|消息|对比|比较|差异|相差|变化|多少|几盒|几件|分组|合并|筛选|过滤|保留|取前|前\d+|^(?:仅|只)?(?:数量|大于|小于|高于|低于|超过|不少于|至少|至多|最大|最小)|^换一批|^重新开始|平均|均值|占比|比例|百分比/u
const hasCount=new RegExp(numberSource+'\\s*'+unitSource,'iu')
const hasData=/[\d零一二三四五六七八九十百千两]/u
const briefQuantity=/(?:做|写|制定|起草|拟定|编制|设计|准备|提供|生成|给出|输出)\s*[一1]\s*份(?=[\p{Script=Han} ]{0,16}(?:方案|计划|预案|规划|策划|报告|建议|评估))/u
const startsRow=/^([\p{Script=Han}a-zA-Z]{1,64}?)\s*(?:[:=×]|有|共)?\s*(?:[+-]?\d|[两一二三四五六七八九十百千零])/u

// 只接受完整的场地容量或排班时长条款，不能吞掉同段商品名或其他数量。
const eventCount=String.raw`(?:\d{1,6}|[零一二三四五六七八九十百千两]{1,8})`
const venue='(?:(?:每|单)(?:个|间)?)?(?:教室|会场|会议室|场地|报告厅)'
const seats=new RegExp('^(?:'+venue+'(?:有|共有|设有)?'+eventCount+'个?(?:座位|席位)|'+
  '(?:'+venue+')?(?:座位|席位)数?(?:有|为|是|:)?'+eventCount+'个?)$','u')
const duration=new RegExp('^(?:每场|单场|每轮|每班|活动|可用|换场|转场|场间休息|场间间隔|间隔|休息)'+
  '(?:时长|时间|持续|需|预留)?(?:至少|至多|最多|不少于|不得少于|不超过|不得超过|为|是|:)?'+
  eventCount+'(?:[.]\\d{1,2})?(?:小时|分钟)$','u')
const hostSeat=new RegExp('^(?:每[场轮])?主持人(?:须|必须|需要|需|将)?占(?:用|去)?'+eventCount+'个?(?:座位|席位|座|席)$','u')
// 时间和上限是策划条件。仅在独立子句中排除有效时刻和明确的费用上限，不掩盖普通开支行。
const eventClock=/^(?:活动)?(?:开始时间|开场时间|结束时间|截止时间|开场)(?:为|是|:)?(?:[01]?\d|2[0-3]):[0-5]\d$/u
const eventCap=/^(?:本次|活动)?(?:总)?费用上限(?:为|是|:)?\d{1,8}(?:\.\d{1,2})?元$/u
const eventFee=new RegExp('^(?:其中|固定|已知)?(?:材料|物料|印刷|打印|宣传|场地|场地租赁|场地布置|设备租赁|茶点|茶歇|餐饮|交通|布置|清洁)'+
  '费(?:用)?(?:为|是|:)?(?:\\d{1,18}(?:[.]\\d{1,8})?|[零一二三四五六七八九十百千两]{1,8})元$','u')

/** 只在明确委托策划时标记独立条件。保留非空占位，混入商品行仍须走不完整清单校验。 */
function maskPlanningConditions(text:string) {
  if(!/(?:请|帮我|制定|拟定|编写|设计|准备|提供|给出|做|写)[^,;。!?\n]{0,40}(?:方案|计划|预案|策划|排班)|(?:为|帮)[^,;。!?\n]{1,24}策划/u.test(text)) return text
  const masked=text.replace(/(?:^|(?<=[,;、。!?\n]))[ \t]*(?:本次|活动)?总?(?:预算|经费)[ \t]*(?:上限|最多|至多|不得超过|不能超过|不超过|不高于|限)?(?:为|是|:)?[ \t]*(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|[零一二三四五六七八九十百千两]{1,8})[ \t]*元(?:以内)?[ \t]*(?=$|[,;、。!?\n])/gu,'预算')
  // 同时明确预算和开支要求才识别活动费用。禁止把一般金额、商品、备用金或名册视作策划条件。
  const list=/清单|订单|商品|备用金|名册|名单|名录|通讯录|客户资料/u.test(text)
  const costing=!list && masked!==text && /开支|支出|分项费用|费用明细/u.test(text) &&
    /(?:制定|拟定|起草|编写|设计|准备|提供|请给|给出|做|写)[^,;。!?\n]{0,40}(?:方案|计划|预案|策划)|(?:请|为|帮)[^,;。!?\n]{0,24}策划/u.test(text)
  return masked.replace(/[^,;、。!?\n]+/gu,part=>{
    const trimmed=part.trim()
    if(!list && (eventClock.test(trimmed) || eventCap.test(trimmed))) return '活动条件'
    const clause=part.replace(/ /gu,'')
    return seats.test(clause) || duration.test(clause) || hostSeat.test(clause) || costing && eventFee.test(clause) ? '活动条件' : part
  })
}

// 用与行解析相同的判据排除交付物份数，不改变后续模型或工具看到的原文。
export function rowMaterial(text:string) {
  return maskPlanningConditions(text).replace(briefQuantity,'')
}

// 表头必须明确且列位置唯一。拒绝缺列、多列与公式，不能从损坏的表里只取一部分。
function table(text:string):TaskRow[]|'invalid'|undefined {
  const lines=text.split('\n').map(line=>line.trim()).filter(Boolean)
  const start=lines.findIndex(line=>/^(?:\|\s*)?(?:名称|标签|品名|商品|项目|数量|店铺|分组|单位)\s*[\t|,]/u.test(line))
  if(start<0) return
  if(start>1 || start && !directions.test(lines[0])) return 'invalid'
  const separator=lines[start].includes('|')?'|':lines[start].includes('\t')?'\t':','
  const cells=(line:string)=>line.replace(/^\||\|$/gu,'').split(separator).map(value=>value.trim())
  const header=cells(lines[start]).map(name=>name.replace(/^(?:标签|品名|商品|项目)$/u,'名称').replace(/^店铺$/u,'分组'))
  if(!header.includes('名称') || !header.includes('数量') || new Set(header).size!==header.length ||
    header.some(name=>!['名称','数量','分组','单位'].includes(name))) return 'invalid'
  const rows:TaskRow[]=[]
  for(const line of lines.slice(start+1)) {
    const values=cells(line)
    if(!rows.length && separator==='|' && values.every(value=>/^:?-+:?$/u.test(value))) continue
    if(values.length!==header.length || values.some(value=>!value)) return 'invalid'
    const row=makeRow(values[header.indexOf('名称')],values[header.indexOf('数量')]+(values[header.indexOf('单位')]??''),values[header.indexOf('分组')])
    if(!row || rows.length>=maxTaskRows) return 'invalid'
    rows.push(row)
  }
  return rows.length ? rows : 'invalid'
}

export function readRows(text:string):TaskRow[]|'invalid' {
  if(text.includes('\n')) {
    // 只剥离独占首行、无数量和指令的分类标题。后续分组和每一条数量仍须完整解析。
    const title=/^([\p{Script=Han}a-zA-Z]{1,20})清单\s*[:：][ \t]*\n/u.exec(text)
    if(title && !intro.test(title[0])) {
      if(!validLabel(title[1])) return 'invalid'
      text=text.slice(title[0].length)
    }
    const parsed=table(text)
    if(parsed) return parsed
  }
  const rows:TaskRow[]=[]
  let group:string|undefined
  let awaitingGroup=false
  let incomplete=false
  let malformed=false
  for(const raw of maskPlanningConditions(text).split(/[,;、。!?\n]/u)) {
    let part=raw.trim().replace(intro,'')
    if(!part || /^(?:换|另|新)一(?:批|组)$/u.test(part)) continue
    // 前缀必须有显式结束位置；不要把任意自然语言当成品名。
    if(part.includes(':') && directions.test(part.split(':',1)[0])) part=part.slice(part.indexOf(':')+1).trim()
    if(!part) continue
    const header=grouped.exec(part) ?? /^(.{1,32}?(?:店铺|店|仓|组|区|仓库))\s+(?=[\p{Script=Han}a-zA-Z])/u.exec(part)
      ?? /^【([^】]+)】\s*/u.exec(part) ?? /^(.{1,64}?):$/u.exec(part)
    if(header && !parseScalar(part.slice(header[0].length))) {
      group=header[1].trim()
      if(awaitingGroup || !validLabel(group) && !/^第[一二12]组$/u.test(group)) return 'invalid'
      awaitingGroup=true
      part=part.slice(header[0].length).trim()
      if(!part) continue
    }
    if(directions.test(part) && (!hasCount.test(part) ||
      /(?:数量|大于|小于|高于|低于|超过|不少于|不低于|不高于|至少|至多|(?:前|最大|最小)\s*\d+\s*(?:条|个)|生成一个表格|这几笔|这两笔|上面两笔)/u.test(part))) continue
    // “为周六读书会做一份方案”中的星期和份数都不算清单。其他数字或计量单位仍按原文校验。
    const probe=part.replace(briefQuantity,'')
    const weekdayOnly=probe!==part && !hasCount.test(probe) &&
      !hasData.test(probe.replace(/(?:周|星期|礼拜)\s*[一二三四五六1-7]/gu,''))
    if(!hasData.test(probe) || weekdayOnly) {
      incomplete=true
      continue
    }
    const parsed=readPart(part,group,rows)
    if(parsed==='unquantified') return 'invalid'
    if(!parsed) {
      const label=startsRow.exec(part)?.[1]
      malformed ||= !!label && validLabel(label) && (hasCount.test(part) || /[:=]\s*[+-]?\d/u.test(part))
      incomplete=true
    } else awaitingGroup=false
  }
  if(malformed || rows.length && (incomplete || awaitingGroup) || rows.length>maxTaskRows) return 'invalid'
  return rows
}
