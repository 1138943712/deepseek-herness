import assert from 'node:assert/strict'
import test from 'node:test'
import { inlineReceipt } from '../../apps/gateway/agent-display.ts'
import { reconnectChat } from '../../apps/pilot/chat-reconnect.ts'
import { isRecoveryData, RecoveryStatus } from '../../packages/contracts/agent-recovery.ts'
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

test('协作只展示固定分工和阶段，私有流及原消息恢复都拒绝越界码、外部角色和任务原文',async()=>{
  const roles=[
    [140,'协作调度'],[150,'数据分析'],[160,'清单核查'],[170,'报表整理'],
    [180,'独立复核'],[190,'方案起草'],[200,'风险评估'],[210,'综合答复'],[220,'任务研判'],[260,'答案校验'],
    [310,'方案起草'],[320,'方案起草'],[330,'方案起草'],[340,'方案起草'],[350,'方案起草'],[360,'综合答复'],
  ] as const
  for(const [operationCode,role] of roles) {
    for(const [phaseCode,status] of [[10,'进行中'],[20,'已完成'],[30,'已停止']] as const) {
      const event={kindCode:ChatStep.Task,operationCode,phaseCode}
      assert.deepEqual(chatData(envelope(event)),event)
      const text=progressText(event)
      assert.ok(text.startsWith('【'+role+'】') && text.endsWith(' · '+status))
      assert.ok(text.slice(role.length+2).split(' · ')[0].length>0)
      assert.ok(isRecoveryData({statusCode:RecoveryStatus.Working,reply:'',progress:[event]}))
    }
  }
  const start={kindCode:50,operationCode:150,phaseCode:10}
  for(const row of [{...start,operationCode:'150'},{...start,operationCode:300},{...start,phaseCode:'10'},
    {...start,role:'private'},{...start,instruction:'private'},{...start,answer:'private'}]) {
    const seen:ChatProgress[]=[]
    await assert.rejects(readChatStream(chunks(frame(row)+frame(reply)),event=>seen.push(event)))
    assert.deepEqual(seen,[])
    assert.equal(isRecoveryData({statusCode:RecoveryStatus.Working,reply:'',progress:[row]}),false)
  }
})

test('本地核算与协作中的只读计算使用不同标签，支持恢复但不虚构模型角色',()=>{
  for(const operationCode of [230,240,250,270,280,290] as const) {
    const event={kindCode:ChatStep.Task,operationCode,phaseCode:20} as const
    assert.deepEqual(chatData(envelope(event)),event)
    assert.ok(isRecoveryData({statusCode:RecoveryStatus.Working,reply:'',progress:[event]}))
    assert.ok(progressText(event).includes('未请求模型')===(operationCode===230))
    assert.doesNotMatch(progressText(event),/【/u)
  }
})

test('并行协作断流后只读补齐未播进度，保留同角色多次分工、乱序完成和停止记录',async()=>{
  const progress:ChatProgress[]=([
    [140,10],[140,20],[150,10],[160,10],[150,10],[160,20],[60,20],[150,20],[40,20],
    [150,20],[70,20],[180,10],[180,30],
  ] as const).map(([operationCode,phaseCode])=>({kindCode:ChatStep.Task,operationCode,phaseCode}))
  const stopped={statusCode:RecoveryStatus.Stopped,reply:'复核已停止。',progress}
  const ref={marker:'private',eventId:'question',turn:2}
  const seen:ChatProgress[]=[]
  let starts=0,reads=0
  const run=reconnectChat(async(_marker,_signal,emit)=>{
    starts++
    await readChatStream(chunks(progress.slice(0,5).map(frame).join(''),true),event=>emit?.(event))
    return {reply:'未收到终帧就交付',local:false}
  },async(path,body)=>{
    reads++
    assert.deepEqual(seen,progress.slice(0,5))
    assert.equal(path,'/api/v1/agent/recover')
    assert.deepEqual(body,{marker:ref.marker})
    return {status:200,body:JSON.stringify(envelope(stopped))}
  },async()=>{})
  assert.deepEqual(await run(ref.marker,new AbortController().signal,event=>seen.push(event)),{reply:stopped.reply,local:false})
  assert.equal(starts,1)
  assert.equal(reads,1)
  assert.deepEqual(seen,progress)
  assert.deepEqual(inlineReceipt(ref,stopped),{eventId:'question',turn:2,waiting:false,
    text:['任务已停止',...progress.map(progressText),'',stopped.reply].join('\n')})
})
