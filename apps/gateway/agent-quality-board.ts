import type { AgentDay,AgentDeliveries,agentStepCodes,deliveryOutcomeCodes } from '../../packages/contracts/agent-settings.ts'

/** 以独立函数注入管理页。只处理通过契约校验的现有匿名聚合，分开计算自然日与滚动窗口。 */
export function qualityBoard() {
  function ratio(value:bigint,base:bigint) {
    if(!base) return '—'
    const tenths=(1000n*value+base/2n)/base
    return (tenths/10n)+'.'+(tenths%10n)+'%'
  }
  function reviews(days:AgentDay[],steps:typeof agentStepCodes) {
    const totals=new Map<number,bigint>()
    let recovered=0n,resumed=0n
    for(const day of days) {
      for(const {kind,count} of day.events) totals.set(kind,(totals.get(kind)??0n)+BigInt(count))
      recovered+=BigInt(day.recovered)
      resumed+=BigInt(day.resumed)
    }
    const pass=totals.get(steps.quality_pass)??0n
    const repair=totals.get(steps.quality_repair)??0n
    const clarify=totals.get(steps.quality_clarify)??0n
    const reviewed=pass+repair+clarify
    return {pass,repair,clarify,reviewed,passRate:ratio(pass,reviewed),repairRate:ratio(repair,reviewed),
      recovered,resumed,recoveryRate:ratio(recovered,resumed),tools:totals.get(steps.tool)??0n}
  }
  function delivery(data:AgentDeliveries,codes:typeof deliveryOutcomeCodes) {
    // 契约限定 outcomeCode + reasonCode 唯一，已交付只有一个无主因分组。
    const done=data.groups.find(g=>g.outcomeCode===codes.delivered)
    const failed=data.groups.filter(g=>g.outcomeCode===codes.undelivered)
    const top=failed.sort((a,b)=>b.runs-a.runs || (a.reasonCode??0)-(b.reasonCode??0))[0]
    function average(value:string|null|undefined,coverage:number|undefined) {
      if(!done?.runs || !done.calls || done.calls!==coverage || !value) return '—'
      const [whole,part='']=value.split('.')
      const units=BigInt(whole+part.padEnd(10,'0'))
      const runs=BigInt(done.runs)
      const average=(units+runs/2n)/runs
      if(!average && units) return '<¥0.0000000001'
      const digits=average.toString().padStart(11,'0')
      const fraction=digits.slice(-10).replace(/0+$/u,'')
      return '¥'+digits.slice(0,-10)+(fraction?'.'+fraction:'')
    }
    return {done,top,undelivered:failed.reduce((n,row)=>n+BigInt(row.runs),0n),
      estimate:average(done?.estimatedCost,done?.estimateCount),actual:average(done?.cost,done?.billedCount)}
  }
  return {reviews,delivery}
}
