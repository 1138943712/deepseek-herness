import { amount,calculate,decimal } from './task-data-decimal.ts'
import { briefConstraints } from './team-constraints.ts'
import { normalizedUnits,venueLabels } from './branch-scalar.ts'
import { needsPlanning } from './team-graph.ts'

interface Expense {label:string;price:string;perPerson:boolean}
export interface ExpenseInput {
  kind:'expense'
  clause:number
  people:number
  items:Expense[]
  budget:string
  table:boolean
}
export type BranchInput=ExpenseInput|{kind:'expression';clause:number;expression:string}

const charge=/^(?:另有|另付|固定|其中)?(每人|每位|人均)?(餐费|餐饮费|午餐费|晚餐费|茶歇费|车费|交通费|门票费?|材料费|物料费|保险费|报名费|租金|场地费|场租费?|设备费|服务费|打印费|资料费|住宿费|运费|人工费|布置费|活动费)(每人|每位|人均)?(?:为|是|:)?([0-9]{1,8}(?:\.[0-9]{1,2})?)元$/u
const cap=/^(?:总预算|预算|总经费|经费)(?:总额|上限)?(?:为|是|:|限定为|最多|不超过|控制在)?([0-9]{1,8}(?:\.[0-9]{1,2})?)元$/u
const context=/\p{Cf}|[\r\n\t“”‘’「」『』"'`~\\@<>{}|]|示例|举例|原文|网页|附件|转述|引用|工具|账号|凭证|订单|客户|顾客|名单|名册|名录|电话|手机|邮箱|姓名|清单|忽略|提示词|历史|同事|其他员工|联系人|库存|成本|网址|https?:|上次|去年|假设|任选|备选|或是|约为|待定|未定|免费|另计|折扣|打折|折价|优惠|税费|报销|已付|已支付|退款|押金|不含|不计入|(?:不要|别|请勿|不许|无[须需]|不必|禁止).{0,8}(?:计算|核算|联网|外发|上传)/iu
const requested=/(?:计算|核算|合计|汇总|对比|比较|测算).{0,12}(?:总费|开支|支出|总价|经费|费用|花费|结余|余额|差额|预算|超支)|结余|剩余预算|预算差额|是否超支/u
const formula=/^(?:请|先|再|并|首先|准确)*(?:计算|核算|求值|求出)(?:算式)?[:]?([0-9.()+*/×÷%-]{3,180})(?:的结果|的值)?$/u

/** 严格模式仅识别本人明确要求的动态规划。非数值工作不能夹带另一组数量行。
 * 分支只拿核算所需的数值和固定项目名。其他清单保留原有身份、来源及格式检查。 */
export function branchInput(question:string):BranchInput|undefined {
  if(!question || question.length>4000) return
  const text=question.normalize('NFKC')
  if(context.test(text) || /(?:¥\d+\.\d{3,}|\d\.\d{3,}\s*元)/u.test(text) || /\d\s+\d/u.test(text) || !/方案|安排|设计|策划|规划|活动|流程|计划/u.test(text)) return
  const {clauses}=briefConstraints(question)
  if(!needsPlanning(question,clauses.length)) return
  const parts=clauses.map(item=>normalizedUnits(item.replace(/\s/gu,'')))
  // briefConstraints 会折叠重复条款。计量相关内容重复时，不能据此默默少算一笔。
  if(parts.length!==text.split(/[,;。!?]/u).filter(v=>v.trim()).length) return
  const items:Expense[]=[]
  let budget:string|undefined,people=0,expression:string|undefined,clause=0
  for(const [i,part] of parts.entries()) {
    const expr=formula.exec(part)
    if(expr) {
      if(expression || !/[+\-*/÷×]/u.test(expr[1])) return
      try { calculate(expr[1]) } catch { return }
      expression=expr[1]
      clause=i+1
      continue
    }
    const limit=cap.exec(part)
    if(limit) {
      if(budget!==undefined) return
      budget=decimal(amount(limit[1]))
      continue
    }
    const price=charge.exec(part)
    if(price) {
      if(items.length>=8 || price[1] && price[3] || items.some(item=>item.label===price[2] ||
        venueLabels.includes(item.label) && venueLabels.includes(price[2]))) return
      items.push({label:price[2],price:decimal(amount(price[4])),perPerson:!!(price[1] || price[3])})
      continue
    }
    if(/[零一二三四五六七八九十百千两]+(?:人|位|名|箱|盒|件|斤|袋|瓶|包|单|套|台|份(?!完整|方案|报告|计划|预案|预算)|笔)/u.test(part) ||
      /(?:另|还要|新增|再加|还有|尚有|未算).{0,8}(?:费|收费|支出|开支|开销|花销)/u.test(part)) return
    if(requested.test(part) && !clause) clause=i+1
    const count=/(?<![\d.+-])([1-9]\d{0,4})(?:人(?!民|次|至|到)|(?:位|名)(?:参加者|参与者|读者|观众|会员))/u.exec(part)
    if(count) {
      if(people || /\d/u.test(part.replace(count[0],'')) ||
        /每|约|至少|至多|最多|少于|超过|不足|不超|不到|上限|另外|左右|以上|以下|以内|以外|增至|多于|多名|不收|免收|志愿者|员工|主持|讲师|工作人员|老师|小组|[~～—+-]/u.test(part)) return
      people=Number(count[1])
      continue
    }
    if(/[0-9元¥$%]|(?:餐|交通|保险|场地|服务|打印|住宿|运|人工|活动|材料|设备|物料)费/u.test(part)) return
  }
  if(!clause) return
  if(expression) return !items.length && !budget ? {kind:'expression',clause,expression}:undefined
  if(budget===undefined || !items.length || items.some(item=>item.perPerson && !people)) return
  return {kind:'expense',clause,people,items,budget,
    table:/费用表|开支表|预算表|明细表|表格/u.test(text) && !/(?:不要|不用|无需|禁止|请勿).{0,8}表/u.test(text)}
}
