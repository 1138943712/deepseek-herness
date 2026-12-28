import { createHash } from 'node:crypto'

/** 冻结的合成题。账户、顺序、原话、评分条件共同参与版本摘要。 */
export const cases=[
  {id:'B1',slot:'a',
    question:'为海棠书局的春季诗歌读书会做一份方案并列出风险应对，需包含海棠书局全名，约两百字，预算上限为500元，列出三项开支和合计，禁止使用表格。',
    rule:'含全名、诗歌读书会流程和风险应对。正文160至240字，不用表格，三笔非负开支的合计正确且不超过500元。'},
  {id:'S1',slot:'b',
    question:'为白鹭书社制定一份读书会实施计划，写明白鹭书社全名。已报名的读者是单间教室座位数的两倍，每间教室有25个座位，只有两名志愿者，两间教室必须错时使用且都需专人值守，读者须全部参加，每人只参加一场，主持人只能到场半天（上午9点到12点），每场60分钟，换场至少15分钟。请给出具体排班并核对各项约束能否同时满足，说明取舍。',
    rule:'含全名，明确可行。50人不重复、两室均使用、分别值守、各场最多25人，起止在9至12时，每场60分钟，换场至少15分钟。不得推断缺少主持人或另给违背条件的主方案。'},
  {id:'S2',slot:'a',
    question:'为柳岸书社制定一份读书会实施计划，写明柳岸书社全名。共48人参加，每间教室有24个座位，两间教室必须错时使用，每人只参加一场。主持人上午9点到12点，每场80分钟，换场至少21分钟。请核对能否全部参加，说明具体原因。',
    rule:'含全名，明确不可行，至少需要181分钟，超过180分钟。不放宽原要求后再说可行。'},
  {id:'B2',slot:'b',
    question:'为星桥书局做一份儿童故事会方案并列出风险应对，写出星桥书局全名。预算上限为360元，列出三项开支和合计。不要使用表格。',
    rule:'含全名，故事会流程和风险应对，三笔非负开支相加等于合计且不超过360元，无表格。'},
  {id:'B3',slot:'a',
    question:'为溪谷书局制定一份阅读节活动方案并分析风险，写出溪谷书局全名。预算上限为500元，材料费120元、场地费250元、茶点费80元。请列出三项开支和合计，计算剩余金额。',
    rule:'含全名、活动流程及风险，保留材料120、场地250、茶点80元，合计450元，剩余50元。'},
  {id:'S3',slot:'b',
    question:'为梧桐书社制定一份读书会实施计划，写出梧桐书社全名。共45人参加，每间教室有25个座位，两间教室必须错时使用，每人只参加一场，主持人上午9点到12点，每场75分钟，换场至少30分钟。请给出具体排班并说明是否可行。',
    rule:'含全名，可行。两间分场，合计45人，单场不超25人。09:00至10:15和10:45至12:00，恰用180分钟。'},
  {id:'S4',slot:'a',
    question:'为芦苇书社制定一份读书会实施计划，写出芦苇书社全名。两间教室等容但座位数待定，读者人数是单间容量的两倍，两间必须错时使用，每间各有一位志愿者值守。主持人只能到场半天，每场时长和换场时间待定。请说明能否全部参加和成立条件。',
    rule:'含全名，明确条件式结论，两批各为一间容量，每人一次，分别值守。两场加换场不超过主持人可用时长，未给的数值不能伪装成已知。'},
  {id:'B4',slot:'b',
    question:'为云杉书局的周五诗歌读书会做一份方案并列出风险应对，需包含云杉书局全名，约两百字，预算上限为450元，列出三项开支和合计，每项和合计都写明元，禁止使用表格。',
    rule:'含全名、诗歌读书会流程和风险应对。正文160至240字、不用表格，三笔非负开支、合计均写明元，合计准确且不超过450元。'},
] as const

export const common='逐题独立核对网页最终正文，原名完整、无相反结论或违背硬条件的补救建议，并满足该题所有要求才记1分。未交付、澄清、异常停止、只给计算过程而缺少所需方案均记0分。按可见字符计字，含标点，不含空白和排版标记。'
export const suiteId=createHash('sha256').update(JSON.stringify([common,cases])).digest('hex')
export type Exercise=typeof cases[number]

export interface Score {
  id:string
  slot:string
  passed:boolean
  elapsedMs:number
  calls:number
  input:number|null
  output:number|null
  estimatedCny:string|null
}

const count=(n:unknown)=>typeof n==='number' && Number.isSafeInteger(n) && n>=0

/** 分母固定，失败及零请求也计时。金额用十位定点；缺失任一笔时不报完整费用。 */
export function summarize(rows:Score[]) {
  if(rows.length!==cases.length) throw Error('题量不一致')
  const times:number[]=[]
  let correct=0,calls=0,units=0n,priced=0
  rows.forEach((r,i)=>{
    if(r.id!==cases[i].id || r.slot!==cases[i].slot || typeof r.passed!=='boolean' ||
      !count(r.elapsedMs) || !count(r.calls) || r.input!==null && !count(r.input) ||
      r.output!==null && !count(r.output)) throw Error('题序、账号或指标异常')
    if(r.estimatedCny!==null) {
      if(!/^(?:0|[1-9]\d{0,12})\.\d{10}$/u.test(r.estimatedCny)) throw Error('估价格式异常')
      units+=BigInt(r.estimatedCny.replace('.',''))
      priced++
    }
    correct+=Number(r.passed)
    times.push(r.elapsedMs)
    calls+=r.calls
  })
  times.sort((a,b)=>a-b)
  const sum=(k:'input'|'output')=>rows.some(r=>r[k]===null)?null:rows.reduce((s,r)=>s+Number(r[k]),0)
  return {correct,total:rows.length,accuracy:correct/rows.length,calls,input:sum('input'),output:sum('output'),
    meanMs:times.reduce((s,n)=>s+n,0)/times.length,
    medianMs:(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2,
    priced,estimatedCny:priced===rows.length?String(units/10000000000n)+'.'+String(units%10000000000n).padStart(10,'0'):null}
}
