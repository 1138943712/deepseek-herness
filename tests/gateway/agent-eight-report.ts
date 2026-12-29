/** 仅汇总本次运行产生的 node:test 事件。不扫描历史日志或员工工作区。 */
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { run } from 'node:test'

const dir=import.meta.dirname
const required=['branch-facts','branch-repair','connector-flow','workfile-agent','agent-eight-verdict']
const groups=[...required,'agent-eight','agent-clarify','agent-wait','agent-resume',
  'agent-limits','agent-quality-board','project-selection']
const files=readdirSync(dir).filter(name=>name.endsWith('.test.ts') &&
  groups.some(base=>name===base+'.test.ts'||name.startsWith(base+'-'))).sort()
const suites=new Map(files.map(file=>[file,{passed:0,failed:0,skipped:0}]))
const tests=new Set<string>()
const labels={delivery:{accepted:0,rejected:0,falseBlock:0,falseAllow:0},
  native:{accepted:0,rejected:0,falseBlock:0,falseAllow:0}}
const route={tested:0,correct:0}
const issues:string[]=[]
const stream=run({files:files.map(name=>join(dir,name)),concurrency:3,timeout:45000})
function record(file:string|undefined,name:string,outcome:'passed'|'failed'|'skipped',line?:number) {
  const suite=basename(file??'')
  const totals=suites.get(suite)
  if(!totals) {issues.push('未识别的测试文件');return}
  if(tests.has(name)) {issues.push(suite+' 测试标题重复');return}
  tests.add(name)
  totals[outcome]++
  if(outcome!=='passed') issues.push(suite+' L'+(line??'?')+' '+outcome)
}
stream.on('test:pass',d=>{
  if(d.details.type!=='suite') record(d.file,d.name,d.skip!==undefined||d.todo!==undefined?'skipped':'passed',d.line)
})
stream.on('test:fail',d=>record(d.file,d.name,'failed',d.line))
stream.on('test:diagnostic',({message})=>{
  if(!message.startsWith('agent-eight ')) return
  const parts=message.split(' ')
  const [,kind,expected,actual]=parts
  if(parts.length===4 && kind==='route' && ['single','compare','conditional','csv','none'].includes(expected) &&
     ['single','compare','conditional','csv','none','wrong'].includes(actual)) {
    route.tested++
    if(expected===actual) route.correct++
  } else if(parts.length===4 && (kind==='delivery' || kind==='native') && /^[01]$/u.test(expected) && /^[01]$/u.test(actual)) {
    const counts=labels[kind]
    if(expected==='1') {counts.accepted++;if(actual==='0') counts.falseBlock++}
    else {counts.rejected++;if(actual==='1') counts.falseAllow++}
  } else issues.push('无法确认样本预期和实际决策')
})
// 必须完整消费测试流。测试文件加载失败、跳过或缺失都使成绩单无效。
let rejectedSettings=0
for await(const event of stream) {
  if(event.type!=='test:stderr') continue
  // 分级额度故意注入一份坏配置，触发一次脱敏异常。禁止复制请求号或其他原始错误到成绩单。
  if(basename(event.data.file??'')==='agent-limits.test.ts' &&
     /^入口请求异常 [0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\n?$/u.test(event.data.message) && ++rejectedSettings===1)
    continue
  issues.push('测试进程出现非预期的错误输出')
}
for(const name of required) if(!suites.has(name+'.test.ts')) issues.push(name+' 必测文件缺失')
for(const [file,counts] of suites) if(!counts.passed) issues.push(file+' 无已通过样本')
const passed=Array.from(suites.values()).reduce((sum,c)=>sum+c.passed,0)
if(passed<300) issues.push('有效通过样本不足 300 项')
const delivery=labels.delivery,native=labels.native
const verdicts=delivery.accepted+delivery.rejected+route.tested+native.accepted+native.rejected
if(verdicts!==suites.get('agent-eight-verdict.test.ts')?.passed) issues.push('独立决策记录与通过样本不符')
if(delivery.accepted<10 || delivery.rejected<10 || route.tested<20 || native.accepted<5 || native.rejected<7)
  issues.push('独立决策样本不完整')
if(route.correct!==route.tested || delivery.falseBlock || delivery.falseAllow || native.falseBlock || native.falseAllow)
  issues.push('实际决策与预期不一致')
console.log('Agent 第八期离线回归成绩单，合成样例和模拟回执。所有比例仅适用于本次固定测试。')
console.log('独立回归通过 '+passed+'/'+tests.size+'，其中有独立预期和实际决策记录的样本 '+verdicts+' 项。')
console.log('工具路由及来源绑定命中 '+route.correct+'/'+route.tested+'，原生工具模拟选择通过 '+
  (native.accepted+native.rejected-native.falseAllow-native.falseBlock)+'/'+(native.accepted+native.rejected)+'。')
for(const [title,counts] of [['交付事实校验',delivery],['原生工具权限与顺序校验',native]] as const)
  console.log(title+'误拦 '+counts.falseBlock+'/'+counts.accepted+'，误放 '+counts.falseAllow+'/'+counts.rejected+'。')
console.log(JSON.stringify({offline:true,valid:!issues.length,passed,total:tests.size,
  suites:Object.fromEntries(suites),route,...labels,issues}))
if(issues.length) process.exitCode=1
