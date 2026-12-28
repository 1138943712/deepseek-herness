/** 离线读同一批八份合成回执。第二个参数是人工按题库核对后的通过项，例如 B1,S1 或 none。 */
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs'
import {RunStage} from '../../packages/contracts/agent-recovery.ts'
import {agentStepCodes as step} from '../../packages/contracts/agent-settings.ts'
import {ChatStatus} from '../../packages/contracts/chat-codes.ts'
import {fields} from '../../packages/contracts/memory.ts'
import {cases,suiteId,summarize,type Score} from '../gateway/agent-benchmark.ts'

const steps=new Set<number>(Object.values(step))
const successful=new Set<number>([step.constraints_saved,step.model,step.auto_team,step.quality_pass,step.quality_repair])
const count=(n:unknown):n is number=>typeof n==='number' && Number.isInteger(n) && n>=0 && n<=2147483647
const add=(a:number|null,b:number|null)=>a===null || b===null?null:a+b
const money=(amount:bigint)=>String(amount/10000000000n)+'.'+String(amount%10000000000n).padStart(10,'0')
const units=(value:unknown)=>{
  if(value===null)return null
  if(typeof value!=='string' || !/^(?:0|[1-9]\d{0,9})\.\d{10}$/u.test(value)) throw Error('金额格式异常')
  return BigInt(value.replace('.',''))
}

/** 账本按 step_no 顺序读取。只按登记时保存的版本复核估价，绝不据此填充实扣。 */
function usage(row:unknown,position:number) {
  if(!Array.isArray(row) || row.length!==10)throw Error('调用记录格式异常')
  const [index,role,status,input,output,hit,miss,price,estimate,actual]:unknown[]=row
  if(index!==position || !count(role) || !role ||
      status!==ChatStatus.Completed && status!==ChatStatus.Unconfirmed ||
      input!==null && !count(input) || output!==null && !count(output) ||
      !(hit===null && miss===null || count(hit) && count(miss) && hit+miss===input))
    throw Error('调用步骤、状态或用量异常')
  const estimated=units(estimate),billed=units(actual)
  if(price!==null || estimated!==null) {
    if(price!==10 && price!==20 || !count(hit) || !count(miss) || !count(output) ||
       estimated!==(200n*BigInt(hit)+10000n*BigInt(miss)+40000n*BigInt(output))*(price===20?2n:1n))
      throw Error('估价与登记用量不符')
  }
  return {role,input,output,estimated,billed,failed:status===ChatStatus.Unconfirmed}
}

/** 固定题库采用文字协作的两步或四步路径。只有唯一的通过或修正结论才可接受人工给分。 */
function delivered(events:number[],roles:number[]) {
  const chain=roles.join(',')
  if(!['29,30','29,27,28,30','26,27,28,30'].includes(chain))return false
  const times=(kind:number)=>events.filter(e=>e===kind).length
  return events.every(e=>successful.has(e)) && times(step.model)===roles.length && times(step.constraints_saved)===1 &&
    times(step.auto_team)<=1 && times(step.quality_pass)+times(step.quality_repair)===1
}

export function scoreReceipts(receipts:readonly unknown[],passed:string) {
  const grades=passed==='none'?[]:passed.split(',')
  const accepted=new Set(grades)
  if(accepted.size!==grades.length || grades.some(id=>!cases.some(item=>item.id===id)))throw Error('通过项重复或无效')
  if(receipts.length!==cases.length)throw Error('回执数不符')
  const seen=new Set<string>()
  let unbilledCalls=0,unpricedCalls=0,failedCalls=0,billed=0n
  const rows:Score[]=cases.map(({id,slot},i)=>{
    const item=receipts[i]
    if(!fields(item,['id','slot','suiteId','session','event','run','answer']) || item.suiteId!==suiteId ||
      item.id!==id || item.slot!==slot || typeof item.answer!=='string' || !item.answer.trim())
      throw Error('题库、账号或回执不符')
    for(const key of [item.session,item.event]) {
      if(typeof key!=='string' || !/^[0-9a-f]{64}$/u.test(key) || seen.has(key))throw Error('会话或事件异常')
      seen.add(key)
    }
    const run=item.run
    if(!fields(run,['stage','elapsedMs','events','calls']) || !count(run.elapsedMs) ||
      run.stage!==RunStage.Delivered && run.stage!==RunStage.Cancelled && run.stage!==RunStage.Unconfirmed ||
      !Array.isArray(run.events) || !run.events.length || !run.events.every(e=>steps.has(e)) ||
      !Array.isArray(run.calls) || run.calls.length>12)throw Error('运行回执异常')
    const calls=run.calls.map((row,i)=>usage(row,i+1))
    let input:number|null=0,output:number|null=0,estimated:bigint|null=0n
    for(const call of calls) {
      if(call.failed)failedCalls++
      if(call.estimated===null)unpricedCalls++
      if(call.billed===null)unbilledCalls++
      else billed+=call.billed
      estimated=estimated===null || call.estimated===null?null:estimated+call.estimated
      input=add(input,call.input)
      output=add(output,call.output)
    }
    const valid=run.stage===RunStage.Delivered && !calls.some(c=>c.failed) && delivered(run.events,calls.map(c=>c.role))
    return {id,slot,passed:accepted.has(id) && valid,elapsedMs:run.elapsedMs,calls:calls.length,input,output,
      estimatedCny:estimated===null?null:money(estimated)}
  })
  return {rows,summary:summarize(rows),unbilledCalls,failedCalls,unpricedCalls,billedCny:unbilledCalls?null:money(billed)}
}

export function scoreTag(args:string[]) {
  const [tag,passed]=args
  if(args.length!==2 || !/^[a-z0-9-]{1,30}$/u.test(tag))throw Error('评分参数异常')
  const path='.local/bench-'+tag
  const dir=lstatSync(path)
  if(!lstatSync('.local').isDirectory() || !dir.isDirectory() || dir.uid!==process.getuid?.() || dir.mode&0o077)
    throw Error('回执目录不符合本机验收条件')
  return scoreReceipts(cases.map(({id})=>{
    const fd=openSync(path+'/'+id+'.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      const st=fstatSync(fd)
      if(!st.isFile() || st.nlink!==1 || st.uid!==dir.uid || st.mode&0o077 || st.size>512*1024)
        throw Error('回执文件异常')
      const record:unknown=JSON.parse(readFileSync(fd,'utf8'))
      return record
    } finally {closeSync(fd)}
  }),passed)
}

if(import.meta.main) {
  try {console.log(JSON.stringify(scoreTag(process.argv.slice(2))))}
  catch {
    // 不回显参数、解析异常、用户原文、文件或会话标识。
    console.error('评分失败，请核对批次、八份原回执及通过项（题号用英文逗号分隔，或填 none）。')
    process.exitCode=1
  }
}
