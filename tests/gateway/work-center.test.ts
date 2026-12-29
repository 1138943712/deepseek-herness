import { test } from 'node:test'
import assert from 'node:assert/strict'
import { centerQuery, centerPath, isTimeline } from '../../packages/contracts/work-center.ts'
import { lessonOptions } from '../../packages/contracts/work-records.ts'
const url=(suffix:string)=>new URL(centerPath+suffix,'http://localhost')
const id='00000000-0000-4000-8000-123456789012'
const change={id,versionNo:2,action:'enable'}
for(const suffix of ['/runs?employee=100','/runs?cursor=','/runs?cursor=123','/runs?cursor='+'f'.repeat(64)+'&cursor=x',
  '/versions?pageNum=-1','/versions?pageNum=1e4','/versions?pageNum=01','/versions?id='+id,'/versions/'+id+'/detail',
  '/lessons?versionNo=2','/feedback','/remove-project','/versions/'+id+'?employeeId=100'])
  test('只读入口拒绝越范围或非规范参数 '+suffix,()=>assert.equal(centerQuery('GET',url(suffix)),undefined))
for(const body of [{...change,employeeId:'2'},{...change,versionNo:0},{...change,action:'edit'},{...change,content:lessonOptions[0]},
  {...change,action:'edit',content:'执行远程工具'},{...change,id:'invalid'},{...change,action:'replace'},{...change,versionNo:'2'}])
  test('经验修改拒绝多余或异常参数 '+JSON.stringify(body),()=>assert.equal(centerQuery('POST',url('/lessons'),body),undefined))
test('按员工路由只接收固定字段和白名单反馈',()=>{
  assert.deepEqual(centerQuery('GET',url('/runs')),{kind:'timeline',cursor:null})
  assert.deepEqual(centerQuery('GET',url('/versions/'+id)),{kind:'work',id})
  assert.deepEqual(centerQuery('POST',url('/remove-project'),{rootId:id}),{kind:'remove',id})
  assert.deepEqual(centerQuery('POST',url('/lessons'),change),{kind:'change',...change})
  for(const content of lessonOptions)
    assert.deepEqual(centerQuery('POST',url('/feedback'),{content,workId:id}),{kind:'feedback',id,content})
})
const row={stageCode:40,startedAt:'2026-01-01T00:00:00Z',resumed:false,workId:id,operations:['已交付'],steps:[],
  calls:[{step:1,template:34,status:20,estimate:'0.0000700000',cost:null}]}
const timeline=(item:unknown)=>({list:[item],nextCursor:null,hasMore:false})
test('估价保留十位小数且允许实扣未知',()=>assert.ok(isTimeline(timeline(row))))
for(const extra of [{eventKey:'foo'},{marker:'foo'},{progress:{}},{calls:[{...row.calls[0],cost:0}]},
  {calls:[{...row.calls[0],estimate:'-1'}]},{steps:[{kind:1,step:2,reason:null,tool:null,ms:-1}]},{operations:['a'.repeat(121)]}])
  test('任务中心拒绝泄露字段或伪造金额 '+JSON.stringify(extra),()=>assert.ok(!isTimeline(timeline({...row,...extra}))))
