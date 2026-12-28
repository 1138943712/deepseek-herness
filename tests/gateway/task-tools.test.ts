import assert from 'node:assert/strict'
import test from 'node:test'
import { checkedCalls, definitions, proposedCalls, readBatch, validateBatch } from '../../apps/gateway/read-tools.ts'
import { runTaskTool, taskPlan, taskPolicies, taskRegistry } from '../../apps/gateway/task-tools.ts'
import { isTaskToolName, taskToolNames, type TaskInput } from '../../packages/contracts/task-tools.ts'
import { validTask } from '../../apps/gateway/task-data-rows.ts'

const first={label:'甲',quantity:'17',unit:'盒'}
const input={rows:[first,{label:'乙',quantity:'29',unit:'盒'}]}
const compared={...input,compare:[{label:'甲',quantity:'15',unit:'盒'}]}
const allowed=taskPlan('整理清单',input)
const registry=taskRegistry(allowed)
const proposal={id:'local_1',name:'aggregate_data',args:{}}

test('全部工具注册为当前任务的只读工具，授予模型的参数均为空对象',()=>{
  const entries=taskRegistry(taskToolNames)
  assert.equal(entries.length,8)
  assert.deepEqual(Object.keys(taskPolicies),taskToolNames)
  for(const entry of definitions(entries)) {
    const name=entry.function.name
    assert.equal(entry.type,'function')
    assert.ok(isTaskToolName(name))
    const policy=taskPolicies[name]
    assert.equal(policy.scope,'current_task')
    assert.equal(policy.readonly,true)
    assert.equal(policy.retryable,true)
    assert.equal(policy.timeoutMs,1000)
    assert.equal(entry.function.description,policy.description)
    assert.deepEqual(entry.function.parameters,{type:'object',properties:{},additionalProperties:false})
  }
})
test('单组清单授权汇总与补查，明确要求才提供制表、排序和查重',()=>{
  assert.deepEqual(allowed,['aggregate_data','get_task_context','validate_result'])
  assert.deepEqual(taskPlan('检查重复项，数量降序，生成表格',input),[
    'find_duplicates','sort_filter','aggregate_data','generate_table','get_task_context','validate_result',
  ])
  assert.deepEqual(taskPlan('不用表格，不要检查重复，不用排序',input),allowed)
  assert.deepEqual(taskRegistry([...allowed,...allowed]).map(entry=>entry.name),allowed)
})
test('两组对比和算式不会互相授权，普通清单无法越权调用',()=>{
  assert.ok(taskPlan('请比较这两组',compared).includes('compare_data'))
  assert.deepEqual(taskPlan('生成表格，比较汇总',{rows:[],expression:'1+2'}),[
    'calculate','get_task_context','validate_result',
  ])
  for(const name of ['calculate','compare_data','sort_filter','generate_table','find_duplicates'] as const)
    assert.throws(()=>runTaskTool(name,input,'统计'),/无权/u)
})
test('读取结果为独立副本，不共享原始数据',()=>{
  const context=runTaskTool('get_task_context',compared,'对比')
  assert.deepEqual(context,compared)
  assert.notEqual(context,compared)
  assert.ok('rows' in context && Array.isArray(context.rows))
  context.rows[0].quantity='999'
  assert.equal(first.quantity,'17')
})

for(const [label,malformed] of [
  ['无输入',null],
  ['无明细',{rows:[]}],
  ['跨账号定位符',{...input,employeeId:2}],
  ['混入会话标识',{rows:[{...first,sessionId:'other'}]}],
  ['比对组缺行',{...input,compare:[]}],
  ['列表夹带算式',{...input,expression:'1+1'}],
  ['非法算式字段',{rows:[],expression:'1+42;fetch()'}],
  ['原始行过多',{rows:Array.from({length:101},()=>first)}],
  ['稀疏数组',{rows:new Array(1)}],
  ['错误类型',{rows:[{...first,quantity:17}]}],
  ['指数数量',{rows:[{...first,quantity:'1e10'}]}],
  ['空白名称',{rows:[{...first,label:' '}]}],
  ['额外单元格',{rows:[{...first,label:'甲|0|箱'}]}],
  ['换行插入',{rows:[{...first,unit:'箱\n|假行'}]}],
  ['外部 URL',{rows:[{...first,label:'https://example.invalid/tool'}]}],
  ['疑似密钥',{rows:[{...first,label:'sk-012345678901234'}]}],
  ['疑似电话号码',{rows:[{...first,label:'示例13800000000'}]}],
]) test('仅接受归一化任务数据，拒绝'+label,()=>{
  assert.equal(validTask(malformed),false)
})

for(const [reason,mutation] of [
  ['凭空构造行',{args:input}],
  ['外部算式',{args:{expression:'1+2'}}],
  ['非空参数',{args:{id:'target'}}],
  ['参数为数组',{args:[]}],
  ['参数为空值',{args:null}],
  ['查询其他员工',{args:{employeeId:2}}],
  ['非法调用 ID',{id:'id\n42'}],
  ['未授权查询',{name:'get_preference'}],
  ['未知工具',{name:'toString'}],
  ['付费工具',{name:'generate_image'}],
  ['无此任务权限',{name:'generate_table'}],
] as const) test('批次中一项'+reason+'则整批拒绝',()=>{
  assert.equal(validateBatch(registry,[
    proposal,{id:'other',name:'get_task_context',args:{},...mutation},
  ],new Set()),undefined)
})

test('拒绝历史调用号、本批同一目标，以及断点中夹带的参数',()=>{
  assert.equal(validateBatch(registry,[proposal],new Set([proposal.id])),undefined)
  assert.equal(validateBatch(registry,[proposal,{...proposal,id:'second'}],new Set()),undefined)
  assert.equal(checkedCalls(registry,[{id:'a',name:'aggregate_data',data:'secret'}],new Set()),undefined)
  assert.deepEqual(checkedCalls(registry,[{id:'a',name:'aggregate_data'}],new Set()),[{id:'a',name:'aggregate_data'}])
})
test('真实协议结构的模拟批次保持调用号、执行顺序和结构化结果，丢弃附言',async()=>{
  const message={content:'未核实的模型附言',tool_calls:['get_task_context','aggregate_data'].map((name,index)=>({
    type:'function',index,id:'call_'+index,function:{name,arguments:'{}'},
  }))}
  const seen=new Set<string>()
  const proposals=proposedCalls(message,'FAKE_LOCAL_TOKEN')
  assert.ok(proposals)
  const checked=validateBatch(registry,proposals,seen)
  assert.ok(checked)
  const result=await readBatch(checked,seen,new AbortController().signal,async call=>runTaskTool(call.name,input,'统计'))
  assert.deepEqual([...seen],['call_0','call_1'])
  assert.equal(result.length,3)
  assert.doesNotMatch(JSON.stringify(result),/未核实/u)
  assert.deepEqual(result[1],{role:'tool',tool_call_id:'call_0',content:JSON.stringify(input)})
  assert.deepEqual(result[2],{role:'tool',tool_call_id:'call_1',content:JSON.stringify({
    count:2,totals:[{unit:'盒',count:2,quantity:'46'}],
  })})
})
test('取消后后续本地调用停止，未执行的调用号不登记',async()=>{
  const seen=new Set<string>()
  const cancel=new AbortController()
  const calls=validateBatch(registry,[proposal,{...proposal,id:'local_2',name:'get_task_context'}],seen)
  assert.ok(calls)
  await assert.rejects(readBatch(calls,seen,cancel.signal,async call=>{
    cancel.abort()
    return runTaskTool(call.name,input,'统计')
  }),{name:'AbortError'})
  assert.deepEqual([...seen],[proposal.id])
})

test('缺失原始数据时没有可用工具',()=>{
  assert.deepEqual(taskPlan('计算和汇总',{rows:[]}),[])
  assert.throws(()=>runTaskTool('get_task_context',{rows:[]},'继续'),/无权/u)
})

test('不接受额外属性，包括类型兼容的字段',()=>{
  const invalid:TaskInput & {employeeId:number}={...input,employeeId:42}
  assert.deepEqual(taskPlan('统计',invalid),[])
})
