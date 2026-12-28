import { normalize, requirements, scheduleIssues } from './team-schedule.ts'

function clock(n:number) {
  return [Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':')
}

/** 仅给明确、等容量、单日错时的任务提供一种试排。它不替代原话、人员核对或交付检查。 */
export function scheduleExample(question:string):{example?:string} {
  const text=normalize(question)
  if(!/排班|排期|错时|错峰|时间表|时刻表/u.test(text) ||
    /分别|不同容量|不等容|跨日|次日|次晨|第二天|不得分|不能分|不允许分|不分批|每人.{0,12}(?:[两二三四五六七八九2-9]|全部|每)场|每场.{0,10}(?:全员|所有人)/u.test(text)) return {}
  const {concrete,seats,total,window,session,gap,needed,rounds,serial,impossible}=requirements(text)
  if(!concrete || !serial || impossible || !seats || !total || !needed || needed<2 || needed>8 ||
    rounds!==undefined && rounds!==needed || !window || !session?.minutes || session.max || !gap || gap.max) return {}
  const elapsed=needed*session.minutes+(needed-1)*gap.minutes
  const spare=window.end-window.start-elapsed
  if(spare<0) return {}
  const slots=Array.from({length:needed},(_,i)=>{
    const start=window.start+i*(session.minutes+gap.minutes)
    return '第'+(i+1)+'场'+clock(start)+'–'+clock(start+session.minutes)+'，'+Math.min(seats,total-i*seats)+'人'
  })
  const example='按共'+total+'人、每人只参加一场试排，每场只用一间。'+slots.join('。')+
    '。每次换场'+gap.minutes+'分钟，总用时'+elapsed+'分钟，余'+spare+'分钟。仅核算人数与时间，其他要求以原话为准。'
  if(scheduleIssues(question,example).length) return {}
  return {example:'请按原话核验，条件相符则沿用下列安排。'+example}
}
