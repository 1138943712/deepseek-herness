import { parseScalar } from './task-input-rows.ts'

const split=/[,;。!?()\n]/u
const amount='([零一二三四五六七八九十百千两0-9]{1,8})'
const seat='(?:个|张)?(?:座位|席位|座|席|椅子)'
const occupied=new RegExp('(?:占[用去据]?|预留|保留|留出|留|扣[掉除]?)(?:其中|前排|原有)?的?'+amount+'?'+seat,'u')
const forHost=new RegExp('(?:为|给|含|包括|包含|扣除)主持人(?:预留|保留|留出|留|占用|占|的)?'+amount+'?'+seat,'u')
const heldForHost=new RegExp(amount+seat+'(?:预留给|保留给|留给|给|由|供|用于)主持人','u')
const hostCount=new RegExp(amount+'(?:名|位|个)主持人','u')

/** 仅明确、各场一致的主持人占座可从物理容量中扣除。0 为无扣减，undefined 为口径未明。 */
export function hostReservation(text:string):number|undefined {
  let reserved:number|undefined
  for(const part of text.split(split)) {
    const claim=occupied.exec(part)??forHost.exec(part)??heldForHost.exec(part)
    const host=part.includes('主持人')
    if(!claim && !(host && /座位|席位|占座|占席|留座|留席|椅子|就座|入座|坐在|含主持人/u.test(part))) continue
    if(/是否|不确定|待定|可能|如果|部分|仅第|只在|轮流|有时|或|至少|至多|最多|不少于|不超过/u.test(part)) return
    const exempt=/不占|不(?:需要?|用|必|得)(?:给|为)?(?:主持人)?(?:占|留|预留)|无[须需](?:占|留|预留)|不含主持人|不包括主持人|已经?扣除|另设|另备|另加|另计|座位独立|独立座位/u.test(part)
    if(!host) {
      if(exempt) continue
      return
    }
    if(/志愿者|讲师|工作人员|嘉宾|观众|每人|各占|另占.+另占|第[一二三四五六七八1-8][场批]/u.test(part)) return
    const raw=claim?.[1]??hostCount.exec(part)?.[1]
    const n=exempt?0:raw?Number(parseScalar(raw)?.quantity):undefined
    if(n===undefined || !Number.isSafeInteger(n) || reserved!==undefined && reserved!==n) return
    reserved=n
  }
  return reserved??0
}

const everyone='(?:每(?:人|位|名|个)(?!志愿者|讲师|主持人|工作人员)|全员|(?:全体|所有|全部)(?:人|读者|学员|学生|听众|参与者|报名者|报名人员))'
const subject='(?:'+everyone+'|读者|学员|学生|听众)'
const many='(?:[两二三四五六七八九十2-9]|[1-9][0-9]+|多|每[一1]?|各|全部|所有)(?:个)?(?:场|轮|次|批|节课)'
const attend='(?:参加|参与|出席|参会|到场|听完|听取|到齐|听课|听|到会|到|上)'
const repeated=new RegExp(subject+'[^,;。]{0,12}'+attend+'(?:所有|全部|完|这)?'+many+
  '|'+subject+'[^,;。]{0,8}'+many+'(?:都|均|必须|须|需|要|得|也){0,4}'+attend+
  '|'+many+'(?:活动|课程)?(?:都|均|要求|必须|须|需|要){0,4}'+everyone,'u')

/** 区分所有读者都来一次与所有读者每场都来。工作人员跨场出席不增加读者人次。 */
export function repeatedAttendance(text:string) {
  return text.split(/[,;。!?()\n且但]/u).some(part=>{
    if(/(?:不能|不得|不可|禁止)(?:只|仅)(?:听|参加|出席|参与)[一1]场/u.test(part)) return true
    if(/不要求|不必|不用|无需|无须|不需要|不得|禁止|不允许|不参加|分成|分为|分批/u.test(part)) return false
    return repeated.test(part) || /每场.{0,10}(?:全员|所有人)|每人.{0,5}(?:两|[二三四五六七八九2-9])场|(?:每人|读者|全员).{0,10}第[一1]场[与和及、]第[二2]场/u.test(part)
  })
}

// 未知占座或多次出席不适用于单次排班。保留条件式说明，拦截无依据的肯定结论。
export function assertsSchedule(parts:string[],checkAllocation=false) {
  return parts.some(part=>!/(?:无法|不可行|不可能|不能|不满足|不够|不足|待确认|不确定|需确认|尚不明确|能否|是否|只有|否则|才能)/u.test(part) &&
    (/可行|满足|能完成|可以完成|可容纳|没问题|均可|都可|全员可|全部可|可以全部|可全部/u.test(part) ||
      checkAllocation && /每人(?:只|仅)?(?:参加|出席|听)?[1一]场|每场(?:可|最多|容纳|安排|接待){0,3}[0-9零一二三四五六七八九十百千两]+[人名位]/u.test(part)))
}
