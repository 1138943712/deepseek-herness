import { parseScalar } from './task-input-rows.ts'
import { normalize } from './team-schedule.ts'

const amount='([0-9零一二三四五六七八九十百千两]{1,8})'
const room='(?:教室|会议室|活动室|培训室|阅览室|会场|场地)'
const venue=new RegExp('^(?:共有|有|现有|共)?'+amount+'(?:间|个)(等容量?的?)?('+room+')','u')
const equal=/^(?:(?:均为?)?等容量?|(?:容量|座位数|席位数)(?:均|都)?(?:相同|相等|一致))/u
const capacity='(?:容量|座位数?|席位数?)'
const audience=new RegExp('^(?:(?:已?报名的?)?(?:读者|听众|学员|学生|参与者|报名者|参加者)(?:总?人数)?|(?:已?报名|参加|参与)?总?人数)'+
  '(?:是|为|等于)(?:每间|单间|一间)'+room+'?的?'+capacity+'的?'+amount+'倍$','u')
const stagger=new RegExp('^(?:'+amount+'间|各室|每间|各|所有)?'+room+'?(?:均|都)?'+
  '(?:(?:必须|须|需|要求|只能)?(?:错时|错峰|分时|错开)(?:使用|举办|安排)?|(?:不得|不可|不能|禁止)(?:同时|并行)使用)$','u')
const guard=/^(?:各室|每室|每间(?:教室|会议室)?|各场地)(?:均|都|各)?(?:由|有|需|须|需要|安排|配备)?(?:各)?(?:([一1][名位个]志愿者)|专人)(?:负责)?值守$/u
const unknown='(?:待定|未知|未定|未给出|不详|尚?不明确|尚?未(?:确定|确认|明确)|待(?:确定|确认))'
const seats=new RegExp('^(?:单间|每间|各室)?'+room+'?的?'+capacity+'(?:均|都|还)?'+unknown+'$','u')
const host=new RegExp('^主持人(?:(?:只能|仅能|只|仅)?(?:到场|出席|来|有|在场|参加|可用)半天|'+
  '(?:的)?(?:到场|出席|在场|可用)?(?:时间|时段|时长)'+unknown+')$','u')
const session='(?:每场|每批|单场)(?:用时|时间|时长)?'
const gap='(?:换场|转场|场间)(?:时间|时长|用时|间隔)?'
const timing=new RegExp('^('+session+'|'+gap+')(?:[、和及与]('+gap+'|'+session+'))?(?:都|均|还)?'+unknown+'$','u')
// 活动介绍和专名交给文字角色。额外的计算、指定钟点或其他任务不能当作背景丢弃。
const framing=/^(?:请)?(?:(?:为[\p{L}·]{2,24})?(?:制定|做|拟定|给出)(?:一份|一个)?(?:[\p{L}]{0,8}(?:实施计划|活动计划|活动方案|排班方案)|排班|方案)|(?:写出|写明|注明|包含)[\p{L}·]{2,24}的?全名)$/u
const ask=/^(?:请)?(?:说明|判断|分析|核对|给出)?(?:(?:能否|是否)(?:读者|听众|学员)?(?:全部|全员|所有人)?(?:参加|参与|到场|可行|实现)|可行性)?(?:并说明|和|及|与)?(?:成立条件|可行条件|条件|可行性)?$/u

function integer(value:string) {
  const n=Number(parseScalar(value)?.quantity)
  return Number.isSafeInteger(n) && n>0?n:0
}

/** 仅对逐条识别完整的等容错时问题给出条件，不推测座位、主持人出席时刻或额外资源。 */
export function conditionalSchedule(question:string):string|undefined {
  if(!question || question.length>4000) return
  const text=normalize(question)
  if(/预算|费用|占座|占用座位|预留|跨日|次日|次晨|第二天|隔天|具体排班|时间表|时刻表/u.test(text)) return
  let rooms:number|undefined,rounds:number|undefined,serialRooms:number|undefined
  let equalRooms=false,capacityPending=false,serial=false,halfDay=false,hostPending=false
  let durationPending=false,gapPending=false,staff='',roomType=''
  for(let part of text.split(/[,;。!?\n]|但|且/u).filter(Boolean)) {
    // 保留场地声明后紧接的容量及时间条件。其余条款必须整句匹配，不能略去“另需占座”等限制。
    const place=venue.exec(part)
    if(place) {
      const n=integer(place[1])
      part=part.slice(place[0].length)
      if(rooms!==undefined && (rooms!==n || roomType!==place[3] || !stagger.test(part))) return
      rooms=n
      roomType=place[3]
      equalRooms||=!!place[2]
      if(!part) continue
    }
    const size=equal.exec(part)
    if(size) {
      equalRooms=true
      part=part.slice(size[0].length)
      if(!part) continue
    }
    const multiple=audience.exec(part)
    const use=stagger.exec(part)
    const attendant=guard.exec(part)
    const time=timing.exec(part)
    if(multiple && rounds===undefined) rounds=integer(multiple[1])
    else if(!capacityPending && seats.test(part)) capacityPending=true
    else if(use && !serial) {
      serial=true
      if(use[1]) serialRooms=integer(use[1])
    } else if(attendant && !staff) staff=attendant[1]?'每室各由一位志愿者值守。':'每室需专人值守。'
    else if(host.test(part) && !hostPending) {
      hostPending=true
      halfDay=part.endsWith('半天')
    } else if(time) {
      for(const term of time.slice(1)) {
        if(!term) continue
        if(/^(?:每场|每批|单场)/u.test(term)) {
          if(durationPending) return
          durationPending=true
        } else {
          if(gapPending) return
          gapPending=true
        }
      }
    } else if(!framing.test(part) && !(ask.test(part) && /能否|是否|条件|可行性/u.test(part)) &&
      !/^(?:每人(?:只|仅)?(?:参加|参与|出席)[一1]场|(?:读者|听众|学员)(?:需|须|必须)?全部(?:参加|到场))$/u.test(part)) return
  }
  if(!rooms || rooms<2 || !rounds || rounds<rooms || !equalRooms || !capacityPending || !serial ||
    serialRooms!==undefined && serialRooms!==rooms || !hostPending || !durationPending || !gapPending) return
  const gaps=rounds-1
  return '目前尚不能确定能否全员参加。设每室可用座位数为正整数N，报名共'+rounds+'N人。按名单分为'+rounds+
    '批，每批N人，每人只参加一场。各室依次错时使用，换场后再开下一场。'+staff+
    '设每场时长为T，每次换场用时为G，主持人'+(halfDay?'在这半天内':'')+'连续可用时长为H，三者单位相同。'+
    '共需换场'+gaps+'次，须满足'+rounds+'T + '+(gaps===1?'':gaps)+'G ≤ H。'+
    '待核实座位、人员和时长，满足上述条件后方可安排全员参加。'
}
