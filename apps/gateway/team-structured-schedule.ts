import { parseScalar } from './task-input-rows.ts'
import { normalize, requirements } from './team-schedule.ts'

function clock(n:number) {
  return [Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':')
}

function count(value:string|undefined) {
  if(value===undefined) return
  const n=Number(parseScalar(value)?.quantity)
  if(Number.isSafeInteger(n)) return n
}

// 只为原题明确可用的同类场地和人员编号。没有数量、不等容或另有限制时不能假定资源充足。
function staffing(text:string) {
  const place=/([一二三四五六七八九十两\d]+)间(教室|会议室|会场)/u.exec(text)
  const rooms=count(place?.[1])
  const volunteers=count(/([一二三四五六七八九十两\d]+)[名位个]?志愿者/u.exec(text)?.[1] ??
    /志愿者(?:共|只有|仅有|有|为|:)?([一二三四五六七八九十两\d]+)[名位人]/u.exec(text)?.[1])
  if(rooms!==undefined && (!rooms || rooms>8) || volunteers!==undefined && (!volunteers || volunteers>8)) return
  if(/志愿者|专人|值守/u.test(text) && (!volunteers || !rooms || volunteers<rooms)) return
  if(/每间[^,;。]{0,10}[二两三四五六七八九2-9][名位人个](?:志愿者|值守)|只能值守|各自负责|请假|轮班|轮休|不得连/u.test(text)) return
  return {place:place?.[2],rooms,volunteers}
}

type Slot={start:number;end:number;people:number;room?:string;volunteer?:string}

/** 每人参加一场、同一日连续错时。可行性只根据声明的容量、人数、时段和最短换场计算。 */
export function computeSchedule(question:string) {
  const text=normalize(question)
  if(!/排班|排期|错时|错峰|时间表|时刻表|分批|场次|换场|转场/u.test(text) ||
    /不等容|分别(?:有|为|容纳|可坐)|不同容量|跨日|次日|次晨|第二天|不得分|不能分|不允许分|不分批|必须同场|同时参加|并行开[场课]|午休/u.test(text)) return
  const {seats,reserved,total,window,session,gap,needed,limit,rounds:fixed,serial}=requirements(text)
  const staff=staffing(text)
  if(!staff || reserved===undefined || !seats || !total || !needed || !window || !limit || !session?.minutes || session.max || gap?.max ||
    /(?:至多|最多|至少|不少于|不得超过)[一二三四五六七八九两\d]+场/u.test(text)) return
  const rounds=fixed??needed
  const even=/均分|平分|平均分|人数相同/u.test(text)
  if(!rounds || rounds>8 || rounds>total || rounds>1 && (!serial || !gap) ||
    staff.rooms && staff.rooms>rounds && rounds>=needed || even && total%rounds) return
  const minutes=session.minutes
  const change=gap?.minutes??0
  const required=rounds*minutes+(rounds-1)*change
  const feasible=rounds>=needed && required<=limit
  const slots:Slot[]=[]
  if(feasible) {
    for(let i=0;i<rounds;i++) {
      const start=window.start+i*(minutes+change)
      const people=rounds===needed && !even?
        Math.min(seats,total-i*seats):Math.floor(total/rounds)+(i<total%rounds?1:0)
      const slot:Slot={start,end:start+minutes,people}
      if(staff.rooms) {
        const index=i%staff.rooms
        slot.room=staff.place+'ABCDEFGH'[index]
        if(staff.volunteers) slot.volunteer='志愿者'+'甲乙丙丁戊己庚辛'[index]
      }
      slots.push(slot)
    }
  }
  return {seats,reserved,total,needed,rounds,minutes,gap:change,available:limit,required,feasible,slots,
    hosted:text.includes('主持人'),...staff}
}

export type Schedule=NonNullable<ReturnType<typeof computeSchedule>>

export function scheduleBlock(s:Schedule) {
  const held=s.reserved?'每场'+(s.seats+s.reserved)+'座，主持人占'+s.reserved+'座，':''
  const head='共'+s.total+'人，'+held+'每场至多'+s.seats+'人，按每人只参加一场，至少需'+s.needed+'场。'
  if(s.rounds<s.needed)
    return head+'限定'+s.rounds+'场最多容纳'+s.rounds*s.seats+'人，缺'+(s.total-s.rounds*s.seats)+'个名额，无法同时满足。'
  const timing='每场'+s.minutes+'分钟'+(s.rounds>1?'，换场'+(s.rounds-1)+'次、每次'+s.gap+'分钟':'')+
    '，总用时'+s.required+'分钟，'+(s.hosted?'主持人':'')+'可用'+s.available+'分钟，'
  if(!s.feasible) return head+timing+'还差'+(s.required-s.available)+'分钟。原条件下不可行，无法同时满足。'
  const lines=s.slots.map((slot,i)=>'第'+(i+1)+'场'+clock(slot.start)+'–'+clock(slot.end)+'，'+slot.people+'人'+
    (slot.room?'，'+slot.room:'')+(slot.volunteer?'，'+slot.volunteer+'值守':'')+'。')
  const coverage=s.volunteers && s.rooms?'每室固定一人值守。':''
  const spare=s.available-s.required
  return [head,...lines,timing+(spare?'余'+spare+'分钟。':'恰好用满，无机动时间。')+coverage+
    (s.rounds>1?'各场错时，':'')+'全员可参加，方案可行。'].join('\n')
}
