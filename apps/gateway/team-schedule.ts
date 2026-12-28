import { parseScalar } from './task-input-rows.ts'
import { assertsSchedule, hostReservation, repeatedAttendance } from './team-seat-constraints.ts'

type Span={start:number;end:number}
type Session=Span & {people?:number}
const digits='(?:[0-9]{1,6}|[零一二三四五六七八九十百千两]{1,8})'
const clock='(上午|下午|中午|晚上|早上)?('+digits+')(?::([0-5][0-9])|[点时](半|'+digits+')?分?)'
const range=new RegExp('(?<![0-9])'+clock+'(?:[-–—~至到－]+)'+clock+'(?![0-9])','gu')
const individual='(?:每|单)(?:场|批|组|轮)'
const attendee='(?:人|位|名)(?!中|志愿者|工作人员|主持人|老师|讲师|员工)'
const capacity='(?:每间|单间|每个|每场|每批|教室|会场|会议室|场地)(?:教室|会场|会议室|场地)?(?:各|均)?'+
  '(?:最多|限|至多|上限|不超过)?(?:可容纳|容纳|可坐|容量|限额|座位数|席位数)?(?:为|有|是|设有|:)?'
const breakName='(?:转场|换场|间隔|场间休息|场间间隔|换教室)'
const stagger=/(?:错时|错峰|分时|错开)|不重叠|(?:不能|不可|不得|禁止)(?:同时|并行)/u
const optional=/(?:不用|不要求|不需要|不必|无需|无须|不需|不)(?:严格)?(?:错时|错峰|分时|错开)/gu

export function normalize(text:string) {
  return text.normalize('NFKC').replace(/(?<=\d)[ \t]+(?=\d)/gu,',').replace(/[\p{Cf} \t*_\x60]/gu,'')
}

function number(raw?:string):number|undefined {
  if(!raw) return
  const n=Number(parseScalar(raw)?.quantity)
  if(Number.isSafeInteger(n)) return n
}

function count(text:string,pattern:string) {
  return number(new RegExp(pattern,'u').exec(text)?.[1])
}

// 时间均换算成同一天内的分钟。对跨日、缺起止或不合法的钟点不补猜。
function minute(period:string,h:string,m:string) {
  const hour=number(h)
  const mins=m==='半'?30:m?number(m):0
  if(hour===undefined || mins===undefined || hour>23 || mins>59) return
  return (hour+(/下午|晚上|中午/u.test(period) && hour<12?12:0))*60+mins
}

function span(match:RegExpExecArray):Span|undefined {
  const start=minute(match[1],match[2],match[3]??match[4])
  const end=minute(match[5]??match[1],match[6],match[7]??match[8])
  if(start!==undefined && end!==undefined && end>start) return {start,end}
}

function duration(text:string,prefix:string) {
  const m=new RegExp(prefix+'(?:时长|时间|持续|需|预留)?(至少|不少于|不得少于|最多|至多|不超过|不得超过|限时|为|是|:)?('+digits+'(?:[.]\\d{1,2})?)(分钟|小时)','u').exec(text)
  if(!m) return
  const tail=text.slice(m.index+m[0].length)
  const extra=m[3]==='小时' ? count(tail,'^('+digits+')分')??0 : 0
  const minutes=Number(parseScalar(m[2])?.quantity)*(m[3]==='小时'?60:1)+extra
  if(!Number.isSafeInteger(minutes)) return
  return {minutes,min:/至少|少于/u.test(m[1]),max:/最多|至多|超过|限时/u.test(m[1])}
}

export function requirements(text:string) {
  const seatPattern=capacity+'('+digits+')个?(?:座位|座|席位|席|'+attendee+')'
  const physical=count(text,seatPattern) ??
    count(text,'(?:座位|容量|席位)(?:数|为|有|是|:)?('+digits+')个?')
  const reserved=hostReservation(text)
  const repeat=repeatedAttendance(text)
  const seats=physical!==undefined && reserved!==undefined?Math.max(0,physical-reserved):undefined
  const times=count(text,'(?:单间|每间)(?:教室|会场)?(?:容量|座位数?|席位数?)的?('+digits+')倍')
  // “每场容纳 40 名读者”描述容量，不可把 40 当成报名人数。
  const participants=text.replace(new RegExp(seatPattern,'gu'),'')
  const total=count(participants,'(?:已?报名|参会|参加|参与|读者|学员|学生|听众|总人数|总计|合计|接待)(?:人数|者|读者|学生)?(?:为|有|共|是|:)?('+digits+')'+attendee) ??
    count(participants,'(?<![0-9])('+digits+')(?:人|名|位)(?:读者|学员|学生|参与|参加|参会|报名|全部|须|必须)') ??
    count(participants,'(?:^|[,。;]|共|共计|共有)('+digits+')'+attendee) ??
    // 报名基数是原有座位数。主持人占座改变可接待读者数，不改变已报名人数。
    (times && physical ? times*physical : undefined)
  const rounds=count(text,'(?:分成|分为|分|共|安排|举办|举行|办|限|最多|仅|只|须|需|必须|给出|制定|^|[,。;])('+digits+')(?:场|批)(?!地)')
  const windows=[...text.matchAll(range)]
  const window=windows.length===1?span(windows[0]):undefined
  const session=duration(text,individual)
  const available=duration(text,'(?:主持人(?:总共|一共)?(?:只能到场|可用|只有|仅有|最多)|可用时间|总时长)')
  const limit=window ? window.end-window.start : available && !available.min ? available.minutes : undefined
  const gap=duration(text,breakName)
  const serial=stagger.test(text.replace(optional,'')) || !!gap
  const needed=!repeat && total && seats?Math.ceil(total/seats):undefined
  const n=rounds??needed
  const impossible=!!(seats===0 && total || rounds && needed && rounds<needed || n && (serial || n===1) && limit!==undefined &&
    session && !session.max && n*session.minutes+(n-1)*(gap && !gap.max?gap.minutes:0)>limit)
  const concrete=/具体排班|排班表|排出|给出排班|请排班|具体时间|时间表|时刻表|排期表|排班方案/u.test(text)
  return {physical,reserved,repeat,seats,total,rounds,window,session,gap,serial,needed,limit,impossible,concrete}
}

// 只核算主张采用的安排。若用户明确要检查矛盾，提示某安排不可行本身不算违规。
function proposals(answer:string) {
  return answer.split(/[。；;！!\n]/u).map(part=>part.split(/,(?:如果|若|如不可行|假设|假如|一旦)/u)[0]).filter(part=>
    !/不可行|无法满足|违反|不能采用|不可采用|否决|(?<!不)会重叠/u.test(part) &&
    (!/^(?:若|如果|假定|假设|假如|一旦|倘若|如能|备选|替代|除非)/u.test(part) || /主方案/u.test(part)))
}

// 只核对主方案明确声称的事实，条件推演、被排除的方案和疑问句不构成结论。
function statements(lines:string[]) {
  return lines.flatMap(line=>line.split(',')).filter(part=>
    !/若|如果|假设|假如|一旦|除非|备选|不采用|不建议|否定|并非|不是|避免|可能|是否|[?]/u.test(part))
}

function claimedMinutes(part:string) {
  // 净活动时长、可用时长、含场外准备或机动的统计口径，不能与首末场之差直接比较。
  if (/不含|不计|另计|除去|净用时|可用|机动|预留|签到|准备|收尾|缓冲|分钟[+×]/u.test(part)) return
  const result=duration(part.replace(/\((?:含|包括)(?:换场|转场)\)/gu,''),
    '(?:总用时|总耗时|全程用时|合计用时|总时长)(?:共计?|合计|=)?')
  if(result && !result.max && !result.min) return result.minutes
}

function parallel(part:string) {
  // 同时值守、准备不等于同时接待读者。须有同时开展场次或安排参会者的陈述。
  const match=/(?:教室|会场|[甲乙AB]室|[两二2][场室批])(?:均|都)?(同场|同时|同步|并行)(.*)/u.exec(part)
  if(!match || /禁止|不得|不能|不可|不允许|不应/u.test(part.slice(0,match.index))) return false
  const [,mode,action]=match
  return mode==='并行' && !action || /^(?:开场|开课|上课|举行|举办|进行|开展|使用|开放)/u.test(action) ||
    /^(?:安排|接待|容纳)/u.test(action) && people(action)!==undefined
}

function deniesAttendance(part:string) {
  return /(?:无法|不能|没法)(?:全部|全员|都)(?:参加|参与|出席)/u.test(part) &&
    !/同一|同场|同时|一次|单场|[两二2]场/u.test(part)
}

function people(text:string) {
  const value=new RegExp('(?<![0-9]|共|合计|总计|容量|可容纳|志愿者|工作人员)('+digits+')'+attendee,'gu')
  return number([...text.matchAll(value)].at(-1)?.[1])
}

function sessions(lines:string[],window?:Span) {
  const list:(Session & {assigned:boolean})[]=[]
  const ordinal=new RegExp('第'+digits+'[场批](?!离场|入场|进场|出场)','u')
  let column=-1
  for(const line of lines) {
    const cells=line.split('|')
    if(cells.length>1 && cells.some(c=>/^(?:人数|读者人数|人数\(人\))$/u.test(c)))
      column=cells.findIndex(c=>c.includes('人数'))
    const matches=[...line.matchAll(range)]
    for(const [i,match] of matches.entries()) {
      const s=span(match)
      if(!s) continue
      const prev=matches[i-1]
      const before=line.slice(prev?prev.index+prev[0].length:0,match.index)
      const after=line.slice(match.index+match[0].length,matches[i+1]?.index)
      const lead=before.split(/[,、]/u).at(-1)??''
      // “时间安排（…）：第一场…”的冒号后属于下个时段，单独的“时段：第三场”仍保留场次。
      const side=lead+after.split(matches[i+1]?/[,、:]/u:/[,、]/u)[0]
      const numbered=ordinal.test(side)
      const room=/[甲乙AB]室|教室[甲乙AB]/u.test(side)
      if(!numbered) {
        // 换场可以标明始末教室。“换场后乙室”描述正式场次，仍须核对起止时间。
        if(/(?:换场|转场)(?!之?[前后]|完成|结束|完毕)/u.test(side)) continue
        if(!room && /休息|间隔|机动|签到|准备|值守时间|主持人|可用时间|总时段|时间窗口|全程/u.test(side)) continue
      }
      const cell=column>=0 && cells.length>column?number(cells[column]):undefined
      const allocation=cell??people(after)??people(lead)
      list.push({...s,people:allocation,assigned:numbered || room || allocation!==undefined})
    }
  }
  if (list.length<2) return list
  // 总时段可写在任意位置。仅忽略无独立分配、复述原窗口或覆盖至少两场的区间。
  // 取最早结束和最晚开始的两场，不依赖答案中出现的顺序或总结用词。
  const first=list.reduce((a,b)=>a.end<=b.end?a:b)
  const last=list.reduce((a,b)=>a.start>=b.start?a:b)
  return list.filter(s=>{
    if (s.assigned) return true
    if (window && s.start===window.start && s.end===window.end) return false
    return !(first.end<=last.start && s.start<=first.start && s.end>=last.end)
  }).sort((a,b)=>a.start-b.start)
}

/** 只使用本轮明确的参数，不从答案倒推缺失的场地、时间和出席条件。返回固定码，不输出原话。 */
export function scheduleIssues(question:string,answer:string):string[] {
  const text=normalize(question)
  if(!/排班|排期|错时|错峰|换场|转场|场次|分时|每场|每批|每轮|时间表|教室|会议室|分批|分.{1,3}[场批]/u.test(text)) return []
  const {seats,reserved,repeat,total,rounds,window,session,gap,serial,needed,limit,impossible,concrete}=requirements(text)
  const body=normalize(answer)
  const lines=proposals(body)
  const assertions=statements(lines)
  const claims=lines.join('。')
  const slots=sessions(lines,window)
  const issues=new Set<string>()
  const each=count(claims,'(?:每[场批组轮]|各)(?:安排|容纳|接待|为|:)?('+digits+')'+attendee)
  const declared=count(claims,'(?:总人数|报名人数|合计|总计|共计|共|总共)(?:为|有|:)?('+digits+')'+attendee)
  // 独立核对“第一批 20 人，第二批 30 人”，也支持人数和时段分段列出。
  const byGroup=new RegExp('第'+digits+'[场批](?:安排|接待|为|:)?('+digits+')'+attendee,'gu')
  const counts=[...claims.matchAll(byGroup)].map(m=>number(m[1]))
  // 所有路径共用约束。席位不明或需要重复参会时只允许给出条件判断，不能交付按每人一次计算的方案。
  if(repeat || reserved===undefined) {
    if(slots.length || counts.length || each!==undefined || assertsSchedule(assertions,true))
      return [repeat?'attendance_conflict':'seat_capacity']
    return []
  }
  if(impossible) {
    if(slots.length || assertsSchedule(assertions)) issues.add('schedule_impossible')
    else if(/(?<!如|若|如果|一旦)(?:不可行|不可能|不能满足|无法(?:同时|全部)?(?:满足|完成|容纳|安排|实现)|不能兼顾)/u.test(body)) return []
  }
  const expected=rounds??(slots.length || undefined)
  const grouped=expected && counts.length===expected && counts.every(n=>n!==undefined)
  if(seats && counts.some(n=>n!==undefined && n>seats)) issues.add('seat_capacity')
  if(total && expected && each!==undefined && each*expected!==total) issues.add('attendance')
  const groupSum=grouped?counts.reduce((s,n)=>s+(n??0),0):undefined
  if(total && groupSum!==undefined && groupSum!==total) issues.add('attendance')
  if(seats && each && each>seats) issues.add('seat_capacity')
  if(total && declared!==undefined && total!==declared) issues.add('attendance')
  let sum=0, allocated=0
  for(const [i,slot] of slots.entries()) {
    const n=slot.people??each
    if(n!==undefined) {
      if(seats && n>seats) issues.add('seat_capacity')
      allocated++
      sum+=n
    }
    const duration=slot.end-slot.start
    if(session && (duration<session.minutes && !session.max || duration>session.minutes && !session.min))
      issues.add('session_duration')
    if(window && (slot.start<window.start || slot.end>window.end)) issues.add('time_window')
    if(i && serial) {
      const delta=slot.start-slots[i-1].end
      if(delta<0) issues.add('schedule_overlap')
      else if(gap && !gap.max && delta<gap.minutes) issues.add('changeover')
    }
  }
  if(serial && assertions.some(parallel)) issues.add('schedule_overlap')
  if(serial && slots.length>=2 && slots.length>=(rounds??needed??2) && !issues.has('schedule_overlap')) {
    const elapsed=slots[slots.length-1].end-slots[0].start
    if(assertions.some(part=>{
      const minutes=claimedMinutes(part)
      return minutes!==undefined && minutes!==elapsed
    })) issues.add('total_duration')
  }
  if(limit!==undefined && slots.some(slot=>slot.end-slots[0].start>limit)) issues.add('time_window')
  if(total && allocated && allocated===slots.length && sum!==total) issues.add('attendance')
  if(!impossible && total && (groupSum===total || allocated===slots.length && sum===total) &&
    assertions.some(deniesAttendance)) issues.add('attendance_conflict')
  if(!impossible && concrete && window && session && (slots.length<(rounds??needed??1) ||
    total && seats && !grouped && allocated!==slots.length)) issues.add('schedule_missing')
  return [...issues]
}
