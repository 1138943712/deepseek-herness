import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultAgentPolicy as defaults, agentToolCodes } from '../../packages/contracts/agent-settings.ts'
import { taskToolNames } from '../../packages/contracts/task-tools.ts'
import { toolRpc } from '../../apps/gateway/tool-mcp.ts'
import { computeTool, permitsTool, toolCatalog } from '../../apps/gateway/tool-center.ts'
const message=(method:string,params:unknown={})=>({jsonrpc:'2.0',id:47,method,params})
const call=(name:string,text:string)=>message('tools/call',{name,arguments:{text}})
const samples={
  calculate:['计算 12+8','20'],aggregate_data:['整理苹果3盒，香蕉2盒，求合计','5'],
  compare_data:['第一组：甲1盒。第二组：甲3盒。比较差异','2'],find_duplicates:['甲3盒，甲3盒，查重','甲'],
  sort_filter:['甲3盒，乙1盒，升序','乙'],get_task_context:['整理螺母5包，纸盒2箱','螺母'],
  validate_result:['计算 7*8','56'],generate_table:['清单：甲2盒，乙4盒，做成表格','|'],
}

test('目录覆盖所有策略工具，个人数据与任务数据分离',()=>{
  assert.deepEqual(toolCatalog.map(t=>t.name),Object.keys(agentToolCodes))
  assert.deepEqual(toolCatalog.filter(t=>t.mcp).map(t=>t.name),taskToolNames)
  assert.ok(toolCatalog.every(t=>t.readonly && t.cost===0 && t.label && t.timeoutMs>0))
  assert.ok(!permitsTool({...defaults,memoryEnabled:false},'get_preference'))
  assert.ok(!permitsTool({...defaults,memoryEnabled:false},'list_personal_preferences'))
  assert.ok(!permitsTool(defaults,'constructor'))
})
for(const name of Object.keys(agentToolCodes)) test('禁用立即阻断发现和执行 '+name,()=>{
  const policy={...defaults,tools:{...defaults.tools,[name]:false}}
  assert.ok(!permitsTool(policy,name))
  assert.ok(!JSON.stringify(toolRpc(message('tools/list'),policy)).includes('"name":"'+name+'"'))
  const reply=toolRpc(call(name,'计算 7*8'),policy)
  assert.ok(reply && 'error' in reply && reply.error.code===-32602)
})
for(const name of taskToolNames) test('MCP 本地工具通过当前请求计算 '+name,()=>{
  const [text,needle]=samples[name]
  const reply=toolRpc(call(name,text),defaults)
  assert.ok(reply && 'result' in reply && reply.result.content && !reply.result.isError)
  assert.ok(reply.result.content[0].text.includes(needle))
})
for(const [index,body] of [
  null,[],{},message('tools/call'),message('initialize'),{...message('ping'),id:null},
  {...message('ping'),employeeId:1},message('tools/list',{cursor:'x'}),message('tools/call',{name:'calculate',arguments:{text:'计算 1+1',owner:1}}),
  call('get_task_context','继续'),call('get_task_context','客户名单：小明1个，小红2个'),call('get_preference','偏好'),
  call('get_image_status','图片'),call('create_image','生图'),call('calculate','1'.repeat(2001)),
  call('calculate','清单：甲1盒，乙2盒'),call('constructor','计算 1+2'),message('resources/read'),message('tools/list',null),
].entries()) test('拒绝非协议输入或越权工具 '+index,()=>{
  const result=toolRpc(body,defaults)
  assert.ok(result && 'error' in result && result.error.code<0)
})
test('协商协议、探活、通知与清单不依赖跨请求状态',()=>{
  const hello=toolRpc(message('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'test'},capabilities:{}}),defaults)
  assert.ok(hello && 'result' in hello && 'capabilities' in hello.result && hello.id===47)
  assert.equal(toolRpc({jsonrpc:'2.0',method:'notifications/initialized'},defaults),undefined)
  assert.deepEqual(toolRpc(message('ping'),defaults),{jsonrpc:'2.0',id:47,result:{}})
  const list=toolRpc(message('tools/list'),defaults)
  assert.ok(list && 'result' in list && list.result.tools)
  assert.deepEqual(list.result.tools.map(t=>t.name),taskToolNames)
})
test('本地计算超时、撤权不返回旧值',()=>{
  const input={expression:'7*8',rows:[]}
  let now=0
  assert.throws(()=>computeTool(defaults,'calculate',input,'',()=>now+=1001),/超时/)
  assert.throws(()=>computeTool({...defaults,tools:{}},'calculate',input,''),/未开放/)
})
