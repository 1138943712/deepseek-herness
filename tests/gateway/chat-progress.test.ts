import assert from 'node:assert/strict'
import test from 'node:test'
import { chatData, ChatStep, progressText, type ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { readChatStream } from '../../plugins/harness/gateway.ts'

const envelope = (data:unknown) => ({code:200,data,message:'已处理'})
const frame = (data:unknown) => 'data: ' + JSON.stringify(envelope(data)) + '\n\n'
const list = {kindCode:ChatStep.List,count:2}
const detail = {kindCode:ChatStep.Detail,index:2,found:false}
const reply = {reply:'暂时无法核实详情',local:false}
async function* chunks(text:string, split=false) {
  const bytes = Buffer.from(text)
  if (split) {
    for (let i=0;i<bytes.length;i++) yield bytes.subarray(i,i+1)
  } else yield bytes
}

test('私有对话流按帧校验，分隔符和中文拆包、合包、无查询和空列表均可读', async () => {
  assert.deepEqual(chatData(envelope(reply)),reply)
  for (const split of [false,true]) {
    for (const events of [[],[{...list,count:0}],[list,detail],[list,detail,{...detail,index:1,found:true}]]) {
      const received: ChatProgress[] = []
      const body = await readChatStream(chunks([...events,reply].map(frame).join(''),split),event=>received.push(event))
      assert.deepEqual(JSON.parse(body),envelope(reply))
      assert.deepEqual(received,events)
    }
  }
})

test('私有对话流拒绝未知、重复、越界和越权字段，错误或断流不采信答复', async () => {
  const end = frame(reply)
  const first = frame(list), second = frame(detail)
  for (const invalid of [
    '',first,end.slice(0,-1),end+end,end+first,first+first+end,second+end,first+second+second+end,
    frame({...list,count:1})+second+end,first+frame({...reply,local:true}),
    frame({...list,kindCode:'10'})+end,frame({...list,kindCode:99})+end,frame({...list,count:3})+end,
    first+frame({...detail,found:1})+end,first+frame({...detail,index:'2'})+end,
    first+frame({...detail,taskId:'private'})+end,frame({...reply,extra:'private'}),
    end.replace('"code":200','"code":"200"'),end.replace('已处理',''),
    first+'data: {"code":50301,"data":null,"message":"失败"}\n\n',
    first+'data: {}\n\n',frame({...reply,reply:'x'.repeat(72000)}),
  ]) {
    const seen: ChatProgress[] = []
    await assert.rejects(readChatStream(chunks(invalid),event=>seen.push(event)))
    assert.ok(seen.length<=2)
    assert.doesNotMatch(JSON.stringify(seen),/private/u)
  }
})

test('个人偏好查询进度允许六条，拒绝跨领域详情、夹带正文或越界', async () => {
  const preferences = {kindCode:ChatStep.MemoryList,count:6}
  const rule = {kindCode:ChatStep.MemoryDetail,index:6,found:true}
  const seen: string[] = []
  await readChatStream(chunks([preferences,rule,reply].map(frame).join(''),true),
    event=>seen.push(progressText(event)))
  assert.deepEqual(seen,['查询个人偏好 · 找到 6 条','核对第 6 条偏好详情 · 已查到'])
  for (const invalid of [
    [list,{...rule,index:1}], [preferences,detail], [preferences,rule,rule],
    [{...preferences,count:7}], [preferences,{...rule,index:0}], [preferences,{...rule,index:2.5}],
    [preferences,{...rule,memoryId:'private'}], [preferences,{...rule,ruleText:'private'}],
  ]) await assert.rejects(readChatStream(chunks([...invalid,reply].map(frame).join('')),()=>{}))
})

test('任务进度仅允许固定标签，和个人偏好查询可交错，禁止原文、内部参数与无限进度',async()=>{
  const task={kindCode:50,operationCode:40,phaseCode:20} as const
  assert.equal(progressText(task),'汇总数据 · 已完成')
  const events=[task,{kindCode:30,count:1},task,{kindCode:40,index:1,found:true}]
  const seen:ChatProgress[]=[]
  await readChatStream(chunks([...events,reply].map(frame).join(''),true),event=>seen.push(event))
  assert.deepEqual(seen,events)
  for(const row of [{...task,raw:'private'},{...task,phaseCode:40},{...task,operationCode:'40'},{...task,operationCode:41}])
    assert.throws(()=>chatData(envelope(row)))
  await assert.rejects(readChatStream(chunks(frame(task).repeat(65)+frame(reply)),()=>{}))
})
