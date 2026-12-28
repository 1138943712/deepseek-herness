/** 离线核对两个批次。依次传入旧批次、通过题号、新批次、通过题号，无通过项用 none。 */
import {cases,summarize} from '../gateway/agent-benchmark.ts'
import {scoreTag} from './agent-score.ts'

type Report=ReturnType<typeof scoreTag>
const scale=10_000_000_000n

/** 非负十位定点除以正整数，四舍五入。零分母没有可解释的覆盖率或摊销。 */
function divide(units:bigint,denominator:number) {
  if(!denominator)return null
  const n=BigInt(denominator)
  const value=(units+n/2n)/n
  return String(value/scale)+'.'+String(value%scale).padStart(10,'0')
}

function metrics(report:Report) {
  const {correct,total,accuracy,meanMs,medianMs,calls,estimatedCny}=summarize(report.rows)
  const {unbilledCalls,unpricedCalls,failedCalls}=report
  const billedCalls=calls-unbilledCalls
  return {
    correct,total,accuracy:accuracy.toFixed(10),meanMs:meanMs.toFixed(10),medianMs:medianMs.toFixed(10),
    calls,failedCalls,unpricedCalls,estimatedCny,
    estimatedPerCorrectCny:estimatedCny===null?null:divide(BigInt(estimatedCny.replace('.','')),correct),
    billedCalls,unbilledCalls,billingCoverage:divide(BigInt(billedCalls)*scale,calls),
    billedCny:unbilledCalls?null:report.billedCny,
  }
}

export function compareScores(previous:Report,current:Report) {
  // summarize 再核对固定题序和账号。仅输出题号与数值，不复制原回执。
  const before=metrics(previous),after=metrics(current)
  const rows=cases.map(({id},i)=>{
    const a=previous.rows[i],b=current.rows[i]
    return {id,change:a.passed?(b.passed?'持续正确':'退步'):(b.passed?'进步':'仍未通过'),
      elapsedMsDelta:b.elapsedMs-a.elapsedMs,callsDelta:b.calls-a.calls}
  })
  const regressions=rows.filter(row=>row.change==='退步').map(row=>row.id)
  const improvements=rows.filter(row=>row.change==='进步').map(row=>row.id)
  const reviewReasons:string[]=[]
  if(regressions.length)reviewReasons.push('原先通过的题目出现退步')
  if(before.failedCalls)reviewReasons.push('旧批次有失败或未确认调用')
  if(after.failedCalls)reviewReasons.push('新批次有失败或未确认调用')
  return {status:reviewReasons.length?'需复查':'未发现逐题退步或异常调用',reviewReasons,regressions,improvements,before,after,rows}
}

export function compareTags(args:string[]) {
  if(args.length!==4 || args[0]===args[2])throw Error('需要两个不同批次和各自的通过项')
  return compareScores(scoreTag(args.slice(0,2)),scoreTag(args.slice(2)))
}

if(import.meta.main) {
  try {console.log(JSON.stringify(compareTags(process.argv.slice(2))))}
  catch {
    console.error('比较失败，请核对两个独立批次的回执和通过题号。')
    process.exitCode=1
  }
}
