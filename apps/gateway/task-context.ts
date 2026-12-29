import { branchInput } from './branch-input.ts'
import { teamInstruction } from './team-instruction.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import type { TaskInput, TaskRow } from '../../packages/contracts/task-tools.ts'
import { amount, calculate, decimal, quantityPattern } from './task-data-decimal.ts'
import { duplicates, selectRows, taskOptions } from './task-data-rows.ts'
import { inheritControls, type Controls } from './task-input-controls.ts'
import { maxTaskRows, parseScalar, readRows, rowMaterial, validLabel } from './task-input-rows.ts'

export const maxTaskMessages=24

export interface TaskContext {
  input:TaskInput
  /** 需要重新核实的最早消息在传入数组中的下标。 */
  start:number
  intent:'new'|'update'|'continue'|'compare'|'calculate'|'clear'
  /** 仅含仍适用的上轮规范条件。当前消息自行处理，不能用上轮原话拼接。 */
  directives:string
  clarify?:string
  /** 仅从核实过的本人清单和去重要求复原，序号指该组内的原始顺序。 */
  awaitingDuplicate?:ReturnType<typeof duplicates>[number]
  resolvedDuplicate?:true
}

interface State {task:TaskContext; controls:Controls; before?:TaskRow[]}
const missing='找不到可继续使用的任务数据。请提供完整清单，注明名称、数量和单位。'
const incomplete='清单中有无法确认的项目。请每行写一项名称、数量和单位，最多 100 项。'
const ambiguous='无法唯一确定要修改的项目。请核对名称、分组和单位，或重新提供完整清单。'
const needComparison='请分别提供两组要比较的数据，并用“第一组”和“第二组”标明。'
const excluded=/[\p{Cf}“”‘’「」『』"'`~\\@]|(?:^|\n)\s*>|示例|举例|例如|代码|引文|引用|转述|原文|网页|附件|模型回复|工具(?:输出|结果)|系统(?:提示|消息)|翻译|润色|图片|查图|生图|作图|绘图|海报|主图|文案|标题|照片|视频|画一|客户|顾客|手机|电话|联系人|收件|收货|地址|身份证|证件|银行卡|邮箱|其他员工|其他账号|他人|别人|同事|密钥|密码|账号|令牌|验证码|凭证|cookie|api[_-]?key|token|password|secret|bearer|https?:|assistant|developer|system|prompt/iu
const fresh=/新(?:的)?(?:一批|订单|清单|任务|数据)|换(?:一|个|另)(?:批|组|个|任务)|另(?:一批|一组|一份|一个任务)|重新开始|从头开始|不要沿用|不(?:要|再)?(?:用|参考|看|接着|沿用|结合|根据|考虑|读取)(?:之前|以前|刚才|上次|上轮|原来|前面)(?:的)?(?:订单|清单|消息|任务|数据|内容)/u
const reset=/^(?:请|帮我|先)?(?:清空|取消|结束|停止|忘记|删除|丢弃|重置)(?:本轮|本次|这次|当前|这个|刚才|上一个)?的?(?:全部)?(?:任务|订单|清单|数据|上下文|所有项目)$|^(?:重新开始|从头开始|重来|换一批)$/u
const follow=/^(?:继续|接着)(?:吧|执行|处理|做)?$|按.{0,8}(?:习惯|偏好|惯例)(?:整理|统计|处理|汇总|来$|$)|[做制]表|表格|排序|升序|降序|筛选|过滤|分组|从小到大|从大到小|从高到低|从低到高|明细|合计|总计|总数|总量|汇总|查重|重复|去重|平均|均值|占比|百分比|保留.{0,10}(?:前|数量)|分开统计|合并统计|(?:最小|最大|前)\d+(?:名|条|行|项|个|笔)|数量\s*[<>=≥≤]|(?:整理|处理|统计|计算|核对|列出|汇总|排列).{0,14}(?:订单|数据|清单|数量|上面|上文|前文|刚才|这几|这些|前面|之前)|(?:订单|数据|清单|数量|上面|上文|前文|刚才|这几|这些|前面|之前).{0,14}(?:整理|处理|统计|合计|数量|算|核对|多少|几盒|几件)|^(?:再|重新|请|帮我|给我|一共|总共|继续){0,4}(?:整理|统计|相加|求和|核对|校验|验证|多少|几盒|几件|算算)(?:一次|一下|呢|吗|盒|件|个)?$/u
const compare=/对比|比较|差异|变化|相差|差了?多少|相比/u
const resumeOnly=/^(?:请|帮我)?(?:继续|接着)(?:吧|执行|处理|做)?$/u
const resumeList=/^(?:请|帮我)?(?:继续|接着)(?:上(?:一(?:个|笔|份|批|组)|次|轮)|刚才|之前)(?:的)?(?:订单|清单)(?:吧)?$/u
const chooseDuplicate=/^(?:请|帮我)?(?:只|仅)?(?:保留|留下|选择?|取)?第\s*([零一二三四五六七八九十百两\d]+)\s*(?:条|项|笔|个|行)$/u
const mergeDuplicate=/^(?:请|帮我)?合并(?:求和|相加)?$/u
const prose=/(?:排序|分组|查重|去重|筛选|过滤)(?:算法|原理|实现)|解释一下|教程|怎么写|如何实现|(?:写|编|开发).{0,16}(?:算法|程序|脚本|文章|报告|工作汇总)/u

function privateRoster(text:string) {
  return /花名册/u.test(text) || /客户|顾客|客人|联系人|收件|收货|买家|手机号|姓名|住址|个人资料|员工|同事/u.test(text) &&
    /清单|名单|名录|名册|通讯录|登记表|查重|去重|制表|重复项|生成表格/u.test(text)
}

// 名单可能来自表格粘贴、连续行或普通聊天。统一在登记和历史解析前检查，不依赖冒号或协作前缀。
export function rosterInput(raw:string) {
  const text=raw.normalize('NFKC').replace(/\p{Cf}/gu,'')
  return privateRoster(text.replace(/\s/gu,'')) && /[\s:、,;|]/u.test(text)
}

/** 解析未通过的带数量清单不能降级为自由撰稿，尤其是含客户信息、引用或不明来源的行。 */
export function unparsedTeamList(question:string) {
  const normalized=question.normalize('NFKC')
  if(privateRoster(normalized.replace(/[\s\p{Cf}]/gu,''))) return true
  if(!excluded.test(normalized) && branchInput(question)) return false
  const text=rowMaterial(normalized)
  if(!follow.test(text) && !compare.test(text) && !/统计|求和|核算|相加|清单|订单/u.test(text)) return false
  return /(?:\d|[零一二三四五六七八九十百千两])\s*(?:盒|件|元|箱|袋|斤|公斤|个|瓶|包|单|套|台|份)/u.test(text) ||
    /\d[\s\S]*[,;\n][\s\S]*\d/u.test(text) || /\d/u.test(text) && excluded.test(text)
}

// 去掉常见请求语气、任务指代和量词，保留未识别的具体对象，如“苹果和安卓”或“本周工作”。
function subject(text:string) {
  return text.replace(/[\s,;。]/gu,'')
    .replace(/请|帮我|给我|麻烦|把|将|再|重新|接着|继续|然后|并|先|一下|一次|看看|看下|的|了|吗|呢|吧/gu,'')
    .replace(/这次|上次|本次|上面|前面|刚才|之前|原来|现在|当前|修改前后|前后|这组|这|第?[一二两12](?:组|批|份|笔|轮|个|张)/gu,'')
}

// 没有新数量时，比较的对象必须指向当前任务，不能仅凭“比较、变化”等词读取历史。
function comparisonReference(text:string) {
  return !subject(text)
    .replace(/和|与|跟|上月|本月|上周|本周|上期|本期|原|新|数据|数量|订单|清单|明细|对比|比较|相比|相差|差异|变化|差|多少|有何|有什么|生成表格|做成表格/gu,'')
}

// 有明确清单对象时允许自然表达。省略对象时只接受可识别的清单操作短语。
function listFollow(text:string,hasExclusions:boolean) {
  // 先区分本人对历史或偏好的限制，再识别其后要做的事；数据能否沿用仍由 evaluate 决定。
  if(hasExclusions) {
    const clauses=text.split(/[。,;!?\n]/u)
    const first=memoryDirectives(clauses[0])
    if(clauses.length>1 && (first.discardHistory || first.ignore)) text=clauses.slice(1).join(',').trim()
  }
  if(resumeList.test(text)) return true
  if(!follow.test(text) && !/这两笔.{0,6}(?:整理|统计|处理)/u.test(text)) return false
  if(/订单|清单|数量|明细|数据(?!库)|按.{0,8}(?:习惯|偏好|惯例)/u.test(text)) return true
  return !subject(text)
    .replace(/(?:顺带|顺便)(?=查重|去重|汇总|统计|筛选|过滤|排序|分组|核对)/gu,'')
    .replace(/只|仅|要|想|看|给|按|改成|取消|是|多少|几|盒|件|整理|统计|相加|求和|核对|校验|验证|算算|一共|总共|合计|总计|总数|总量|汇总|求|平均[值数]?|均值|占比|百分比/gu,'')
    .replace(/查(?=重复)|查重|检查|查|有没有|重复|去重|项目|项|分开|合并|分组|店铺|品名|商品|标签|筛选|过滤|排序|升序|降序|从小到大|从大到小|从高到低|从低到高|保留|取|(?:最小|最大|前)\d+(?:名|条|行|项|个|笔)?/gu,'')
    .replace(/(?:大于|小于|超过|少于|不少于|不超过|至少|至多|[<>]=?|[≥≤])-?\d+(?:\.\d+)?(?:元|箱|袋)?|生成|做成?|转成|制表|表格?|markdown/giu,'')
}
const append=/^(?:请|帮我|再|还|另外|另|继续|接着|然后|并|并且|也|给我){0,4}(?:添加|加上|加|增加|追加|新增|补上|补充|补入|补)(?:一项|一笔|一条|一下)?\s*:?\s*/u
const remove=/^(?:再|请|帮我|把|将|然后|并){0,4}(?:删除|移除|去掉|删掉|去除|删)\s*:?\s*(.+)$|^(?:把|将)?(.+?)(?:删除|删掉|去掉|移除|不要了)$/u
const modify=/^(?:再|请|帮我|把|将|然后|并){0,4}(.+?)(?:的?数量)?\s*(改成|改为|修改为|调整为|换成|改到|增加|减少|加上|减去|加|减)\s*([+\-]?\d.*|[零一二三四五六七八九十百千两].*)$/u

function notice(start:number,intent:TaskContext['intent'],clarify:string):State {
  return {task:{start,intent,clarify,input:{rows:[]},directives:''},controls:{}}
}

function operation(part:string) {
  const deletion=remove.exec(part)
  if(deletion) return {target:(deletion[1]??deletion[2]).trim(),verb:'删除',raw:''}
  const change=modify.exec(part)
  if(change) return {target:change[1].trim(),verb:change[2],raw:change[3]}
}

function applyChange(rows:TaskRow[],target:string,verb:string,raw:string) {
  const candidates=rows.filter(row=>row.label===target || row.group &&
    [row.group+row.label,row.group+':'+row.label,row.group+' '+row.label,row.group+'的'+row.label].includes(target))
  if(candidates.length!==1) return false
  const row=candidates[0]
  if(verb==='删除') {
    rows.splice(rows.indexOf(row),1)
    return true
  }
  const value=parseScalar(raw)
  if(!value || (value.unit && value.unit!==row.unit)) return false
  if(/增加|减少|加|减/u.test(verb)) {
    const delta=amount(value.quantity)
    if(delta<0n) return false
    row.quantity=decimal(amount(row.quantity)+(/减/u.test(verb)?-delta:delta))
    return quantityPattern.test(row.quantity)
  }
  row.quantity=value.quantity
  return true
}

function update(text:string,original:TaskRow[]) {
  const rows=original.map(row=>({...row}))
  let adding=false
  for(const part of text.split(/[,;、。!?\n]/u).map(s=>s.trim()).filter(Boolean)) {
    const change=operation(part)
    if(change && !append.test(part)) {
      adding=false
      if(!applyChange(rows,change.target,change.verb,change.raw)) return
    } else {
      if(append.test(part)) adding=true
      const items=readRows(part.replace(append,''))
      if(items==='invalid' || !adding && items.length || !items.length && (!follow.test(part) || append.test(part))) return
      rows.push(...items)
    }
  }
  if(rows.length<=maxTaskRows) return rows
}

function expression(text:string) {
  const clean=text.replace(/^(?:请|帮我|给我|计算|算一下|算算|求值|算一算|算出){1,5}\s*:?\s*/u,'')
    .replace(/(?:=|等于|是)?(?:多少|几)?$/u,'').trim()
    .replaceAll('×','*').replaceAll('÷','/').replaceAll('−','-')
  if(!/^[\d +\-/.*%()]+$/u.test(clean) || !/\d/u.test(clean) || !/[\d)%]\s*[+\-*/%]/u.test(clean)) return
  if(/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/u.test(clean) && text===clean) return
  return clean
}

function comparison(text:string):TaskInput|undefined {
  const data=text.replace(/^(?:请|帮我|给我|再|比较|对比|一下|这两组数据|以下两组数据){1,6}\s*:?\s*/u,'')
  const sets=data.replace(/[,;。]\s*(?:请|再|帮我)?(?:比较|对比)(?:一下|差异)?$/u,'').split(/\s*(?:第一组|第二组|[AB]组|上月|本月|上周|本周|上期|本期|原数据|新数据|上次|这次|比较|对比|相比|对照|和|与|以及|vs\.?)\s*:?\s*/iu)
    .map(s=>s.replace(/^[,;。\s]+|[,;。\s]+$/gu,'')).filter(Boolean)
  if(sets.length!==2) return
  const [rows,other]=sets.map(readRows)
  if(rows!=='invalid' && rows.length && other!=='invalid' && other.length) return {rows,compare:other}
}

function evaluate(raw:string,index:number,prior?:State):State|undefined {
  if(raw.length>4000 || Array.from(raw).length>2000 || rosterInput(raw)) return
  const explicit=teamInstruction(raw)
  const text=(explicit??raw).normalize('NFKC').trim().replace(/[。!?]+$/u,'').trim()
  if(!text || excluded.test(text) || prose.test(text) || /^(?:记住|以后|今后|永久|默认|停用|忘掉|删除我的|查询我的|查看我的|我(?:平时|通常|喜欢|习惯)|请记住)/u.test(text)) return
  if(branchInput(explicit??raw)) return
  const policy=memoryDirectives(raw)
  if(policy.inquiry || !policy.ignore && /^我的(?:习惯|偏好)/u.test(text)) return
  if(reset.test(text)) return notice(index,'clear','已停止沿用当前任务数据。')
  const previous=policy.discardHistory || fresh.test(text) || prior?.task.clarify ? undefined : prior
  function success(intent:TaskContext['intent'],input:TaskInput,base?:State):State {
    const {controls,directives}=inheritControls(base?.controls??{},text)
    const before=intent==='update' ? base?.task.input.compare??base?.task.input.rows : base?.before
    const task:TaskContext={intent,input,start:base?.task.start??index,directives}
    const options=taskOptions(directives+'，'+text)
    if(options.dedup && !input.compare && !options.filter.length && !options.filterAsked) {
      const conflicts=duplicates(input.rows).filter(row=>new Set(row.quantities).size>1)
      if(conflicts.length===1) task.awaitingDuplicate=conflicts[0]
    }
    return {task,controls,before}
  }
  // 先识别独立的澄清答复，防止“保留第2条”被当作一行新的数量数据。
  const pick=chooseDuplicate.exec(text)
  if(pick || mergeDuplicate.test(text)) {
    const pending=previous?.task.awaitingDuplicate
    if(!previous || !pending) return notice(index,'continue',missing)
    const {positions,quantities}=pending
    const choice=pick ? Number(parseScalar(pick[1])?.quantity)-1 : 0
    if(!Number.isInteger(choice) || choice<0 || choice>=positions.length) return previous
    const quantity=pick ? quantities[choice] : decimal(quantities.reduce((sum,n)=>sum+amount(n),0n))
    if(!quantityPattern.test(quantity)) return notice(index,'update','合并后的数量超出范围，请重新提供清单。')
    const rows=previous.task.input.rows.flatMap((row,i)=>{
      if(!positions.includes(i+1)) return [row]
      return i+1===positions[choice] ? [{...row,quantity}] : []
    })
    const result=success('update',{rows:selectRows(rows,taskOptions('去重'))},previous)
    result.task.resolvedDuplicate=true
    return result
  }
  if(resumeOnly.test(text)) return previous?.task.input.rows.length ? success('continue',previous.task.input,previous) :
    explicit===undefined ? undefined : notice(index,'continue',missing)
  const formula=expression(text)
  if(formula) {
    try { calculate(formula) } catch(error) {
      return notice(index,'calculate',error instanceof Error ? error.message : '请核对算式。')
    }
    return success('calculate',{rows:[],expression:formula})
  }
  const first=text.split(/[,;、。!?\n]/u,1)[0].trim()
  const edit=operation(first)
  if(append.test(first) && !readRows(first.replace(append,'')).length) return
  if(append.test(first) || edit && (validLabel(edit.target) || edit.verb!=='删除')) {
    if(!previous?.task.input.rows.length) return notice(index,'update',missing)
    const rows=update(text,previous.task.input.compare??previous.task.input.rows)
    if(!rows) return notice(index,'update',ambiguous)
    if(!rows.length) return notice(index,'clear','清单已清空。请提供新数据。')
    return success('update',{rows},previous)
  }
  const comparing=compare.test(text)
  if(comparing) {
    const sets=comparison(text)
    if(sets) {
      // 没有单位、表头或分隔符的两种型号，例如 iPhone 15 和 iPhone 16，不推断为数量。
      if(!/[,:=;\n]|订单|数据|清单|数量|第[一二12]组/u.test(text) &&
        ![...sets.rows,...sets.compare??[]].some(row=>row.unit)) return
      return success('compare',sets)
    }
  }
  const material=comparing ? text.replace(/^(?:请|再|帮我|和|与|跟|将|拿|刚才|上次|上面|上一组|之前|的|数据|清单|订单|对比|比较|一下|新数据|本次|这组){1,12}\s*[:,]?\s*/u,'') : text
  const priorComparison=comparing && comparisonReference(text)
  const rows=priorComparison?[]:readRows(material)
  if(rows==='invalid') return notice(index,'new',incomplete)
  if(comparing) {
    if(!priorComparison && !rows.length) return
    if(!previous?.task.input.rows.length) return notice(index,'compare',missing)
    if(rows.length) return success('compare',{rows:previous.task.input.compare??previous.task.input.rows,compare:rows},previous)
    if(previous.task.input.compare) return success('compare',previous.task.input,previous)
    if(previous.before) return success('compare',{rows:previous.before,compare:previous.task.input.rows},previous)
    return notice(index,'compare',needComparison)
  }
  if(rows.length) return success('new',{rows})
  if(!listFollow(text,policy.discardHistory || policy.ignore)) return
  if(!previous) return notice(index,'continue',missing)
  return success('continue',previous.task.input,previous)
}

/** 仅在本轮确实依赖上文时，由调用方校验身份、会话和消息摘要后再读取本人原话。 */
export function needsTaskHistory(text:string) {
  // 只有“继续”时先查是否有已交付的清单。没有清单则仍走普通对话，不要求提供数量。
  if(resumeOnly.test((teamInstruction(text)??text).normalize('NFKC').trim().replace(/[。!?]+$/u,'').trim())) return true
  return evaluate(text,0)?.task.clarify===missing && !memoryDirectives(text).discardHistory && !fresh.test(text.normalize('NFKC'))
}

/** 按时间顺序重建，只保留当前任务。无关消息切断引用链，缺失的前缀不能猜补。 */
export function parseTask(messages:readonly string[]):TaskContext|undefined {
  let state:State|undefined
  for(let index=Math.max(0,messages.length-maxTaskMessages);index<messages.length;index++) {
    state=evaluate(messages[index],index,state)
  }
  return state?.task
}
