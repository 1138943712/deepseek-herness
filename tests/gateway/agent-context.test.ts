import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { recentChat, type Turn } from '../../apps/gateway/chat-service.ts'
import { digest } from '../../apps/gateway/memory-store.ts'
import { memoryDirectives } from '../../packages/contracts/memory-rules.ts'

const revision=digest('synthetic-revision')
const session=randomUUID()
const question='请把上面的订单整理一下。'
const original='甲17盒，乙29盒。'
const response='历史回答不是订单来源。丙99盒。'

function turn(text:string,previousEventKey?:string,sessionId:string=session):Turn {
  const sourceMessageId=randomUUID()
  const policy=memoryDirectives(text)
  return {
    text,binding:{employeeId:'101',version:1},refs:[],previousEventKey,
    sessionKey:digest('chat',sessionId),eventKey:digest('chat',sessionId,sourceMessageId),
    source:{sessionId,sourceMessageId,outputIndex:1},
    omitHistory:policy.ignore || policy.discardHistory || policy.inquiry || policy.overrides.length>0,
  }
}

function fixture(text=original) {
  let now=0
  const cache=recentChat(()=>now)
  const previous=turn(text)
  cache.add(previous,revision,response)
  return {cache,previous,expire:()=>{now+=30*60_000}}
}

function absent(cache:ReturnType<typeof recentChat>,next:Turn,version=revision) {
  cache.prepareTask(next,version)
  assert.equal(next.taskData,undefined,next.text)
  assert.equal(next.prior,undefined,next.text)
}

test('原消息紧邻时，显式追问和隐式整理请求只带入本人数量，留存来源和摘要',()=>{
  for(const text of [question,'请按我的习惯整理订单','不用之前保存的偏好，把刚才的订单再整理一次。','这次把明细放在前面，整理刚才的订单。']) {
    const {cache,previous}=fixture()
    const next=turn(text,previous.eventKey)
    if (next.omitHistory) assert.deepEqual(cache.get(next,revision),[])
    cache.prepareTask(next,revision)
    assert.equal(next.taskData,'甲17盒，乙29盒',text)
    assert.equal(next.text,text)
    assert.ok(next.prior)
    assert.deepEqual(Object.keys(next.prior).sort(),['eventId','hash'])
    assert.equal(next.prior.eventId,previous.source?.sourceMessageId)
    assert.equal(next.prior.hash,digest(session,next.prior.eventId,original))
    assert.doesNotMatch(JSON.stringify(next.prior),/甲|乙|丙|历史回答/u)
  }
})

test('用户排除前文或提供了新的订单时，不沿用旧数量',()=>{
  for(const text of ['不要参考前文，整理订单。','本次不参考之前的聊天，整理订单。','只看本条消息，整理订单。',
    '帮我整理新订单。','换一批，按我的习惯整理订单。','我通常整理订单的顺序是什么？',
    '请按我的习惯整理订单。甲3盒，乙5盒。','请把上面的订单整理一下。甲4盒，乙6盒。']) {
    const {cache,previous}=fixture()
    absent(cache,turn(text,previous.eventKey))
  }
})

test('账号、授权版本、会话、紧邻事件、偏好版本和有效期均须一致',()=>{
  const {cache,previous,expire}=fixture()
  const next=()=>turn(question,previous.eventKey)
  absent(cache,{...next(),binding:{employeeId:'102',version:1}})
  absent(cache,{...next(),binding:{employeeId:'101',version:2}})
  absent(cache,turn(question,previous.eventKey,randomUUID()))
  absent(cache,turn(question))
  absent(cache,{...next(),source:undefined})
  absent(cache,{...next(),resumed:true})
  absent(cache,{...next(),eventKey:previous.eventKey})
  absent(cache,{...next(),source:{sessionId:randomUUID(),sourceMessageId:randomUUID(),outputIndex:1}})
  absent(cache,turn(question,digest('other-event')))
  absent(cache,next(),digest('new-revision'))
  cache.add(previous,revision,response)
  expire()
  absent(cache,next())
  cache.sweep()
  absent(cache,next())
})

test('没有原消息来源、图片指代或已借用过的材料均不能作为下一轮的订单原文',()=>{
  for (const patch of [{source:undefined},{selected:'1'},{taskData:original}]) {
    const cache=recentChat()
    const previous=turn(original)
    cache.add({...previous,...patch},revision,response)
    absent(cache,turn(question,previous.eventKey))
  }
  const cache=recentChat()
  const previous=turn(original)
  cache.add(previous,revision,response,{current:'image-anchor'})
  absent(cache,turn(question,previous.eventKey))
})

test('只有助手回答包含数量、只有引用资料或插入无关消息时不可继续引用订单',()=>{
  for(const source of ['今天天气如何？','今天读了3本。','我买了2瓶。','“甲17盒，乙29盒。”','客户甲17盒，乙29盒。']) {
    const {cache,previous}=fixture(source)
    absent(cache,turn(question,previous.eventKey))
  }
  const {cache,previous}=fixture()
  const intervening=turn('你好',previous.eventKey)
  cache.add(intervening,revision,response)
  absent(cache,turn(question,previous.eventKey))
  absent(cache,turn(question,intervening.eventKey))
})
