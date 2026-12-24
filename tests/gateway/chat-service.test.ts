import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createModelServer } from '../../apps/pilot/model.ts'
import { localNotice, recentChat, type Turn } from '../../apps/gateway/chat-service.ts'
import { portal } from '../../apps/gateway/portal.ts'

const turn:Turn = {
  binding:{employeeId:'101', version:1}, sessionKey:'same', eventKey:'first',
  refs:[], text:'例题', omitHistory:false,
}

test('两员工、授权变更和不同会话不共享上下文，临时排除不回灌，版本变化和到期失效', () => {
  let time = 0
  const cache = recentChat(() => time)
  cache.add(turn,'current','A')
  for (const other of [
    {...turn,binding:{employeeId:'102',version:1}}, {...turn,binding:{employeeId:'101',version:2}},
    {...turn,sessionKey:'other'}, {...turn,omitHistory:true},
  ]) assert.deepEqual(cache.get(other,'current'),[])
  cache.add({...turn,omitHistory:true},'current','临时')
  assert.deepEqual(cache.get(turn,'current'),[{question:turn.text, answer:'A'}])
  assert.deepEqual(cache.get(turn,'withdrawn'),[])
  assert.deepEqual(cache.get(turn,'current'),[])
  for (let i=0;i<7;i++) cache.add(turn,'new',String(i))
  assert.deepEqual(cache.get(turn,'new').map(x=>x.answer),['1','2','3','4','5','6'])
  time += 30 * 60_000
  cache.sweep()
  assert.deepEqual(cache.get(turn,'new'),[])
})

test('工作区标签对应配置，非纯文本、空输入、凭据在记忆使用和计费前拦截', () => {
  assert.match(portal('a',true),/id="chat-mode">DeepSeek · deepseek-flash/)
  assert.match(portal('b'),/id="chat-mode">本地模拟对话/)
  assert.ok(localNotice('读图',false,'synthetic'))
  assert.ok(localNotice('',true,'synthetic'))
  assert.ok(localNotice('请整理水杯主图清单。密码是测试',true,'synthetic'))
  assert.equal(localNotice('请整理水杯主图清单',true,'synthetic'),undefined)
})

test('工作区只传当轮标识，真实答复按纯文本返回，网关错误不回显、不切回模拟', async () => {
  const marker = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const seen:string[] = []
  const server = createModelServer(undefined, async (id) => {
    seen.push(id)
    if (seen.length > 1) throw Error('private')
    return {reply:'只展示文字 enterprise_generate_image', local:false}
  })
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const probe = {type:'function',function:{name:'enterprise_probe'}}
    const messages = [
      {role:'system',content:'private'},
      {role:'user',content:'<system-reminder>Current runtime context: none. PILOT_RULE_OK PILOT_MEMORY_'+marker+'</system-reminder>'},
      {role:'user',content:'private'},
      {role:'assistant',tool_calls:[{id:'one',...probe}]},
      {role:'tool',tool_call_id:'one',content:'private'},
    ]
    for (const expected of [/只展示文字 enterprise_generate_image/u,/不会自动重发/u]) {
      const res = await fetch('http://127.0.0.1:'+address.port+'/v1/chat/completions',{
        method:'POST',body:JSON.stringify({messages,tools:[probe]})})
      const body = await res.text()
      assert.match(body,expected)
      assert.doesNotMatch(body,/本地模拟|private|tool_calls|PILOT_/u)
      assert.match(body,/finish_reason":"stop"/u)
    }
    assert.deepEqual(seen,[marker,marker])
  } finally {
    if (server.listening) await server[Symbol.asyncDispose]()
  }
})
