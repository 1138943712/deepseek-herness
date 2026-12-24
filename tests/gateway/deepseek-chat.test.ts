import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDeepSeek } from '../../apps/gateway/deepseek.ts'
import { blockedChat, completeChat } from '../../apps/gateway/deepseek-chat.ts'

const key = 'synthetic-chat-only'
const signal = new AbortController().signal
const fixture = { role:'assistant', content:'六只杯子', reasoning_content:'hidden' }
const payload = { choices:[{ finish_reason:'stop', message:fixture }], usage:{ prompt_tokens:52, completion_tokens:4 } }

test('旧配置不授权聊天，记忆复核和聊天独立启停，重复字段拒绝', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-keys-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const path = join(dir,'synthetic.env')
  const save = async (fields: string) => {
    await writeFile(path,'DEEPSEEK_API_KEY=' + key + '\n' + fields)
    return readDeepSeek(path)
  }
  const on = 'DEEPSEEK_CHAT_ENABLED=true\n'
  assert.deepEqual(await save('DEEPSEEK_MEMORY_ENABLED=true'),{review:key})
  assert.deepEqual(await save(on+'DEEPSEEK_MEMORY_ENABLED=false'),{chat:key})
  assert.deepEqual(await save(on+'DEEPSEEK_MEMORY_ENABLED=true'),{chat:key,review:key})
  assert.deepEqual(await save(on+on),{})
  assert.deepEqual(await save(on+'DEEPSEEK_MEMORY_ENABLED=TRUE'),{})
})

test('只向固定地址提交本人纯文本、适用规则和安全历史，按 stop 回执核算', async () => {
  let calls = 0
  const answer = await completeChat(key,'一共有多少？',['清单先给汇总'],[
    {question:'三个加三个杯子',answer:'相加即可'}, {question:'cookie: test',answer:'private'},
  ],signal,async (url,opts) => {
    calls++
    assert.equal(url,'https://api.deepseek.com/chat/completions')
    assert.equal(opts?.redirect,'error')
    assert.equal(new Headers(opts?.headers).get('authorization'),'Bearer '+key)
    const body = JSON.parse(String(opts?.body))
    assert.equal(body.model,'deepseek-flash')
    assert.equal(body.tool_choice,'none')
    assert.equal(body.tools,undefined)
    assert.match(body.messages[0].content,/清单先给汇总/)
    assert.deepEqual(body.messages.slice(1),[{role:'user',content:'三个加三个杯子'},
      {role:'assistant',content:'相加即可'},{role:'user',content:'一共有多少？'}])
    assert.ok(!JSON.stringify(body).includes(key))
    return Response.json(payload)
  })
  assert.equal(calls,1)
  assert.deepEqual(answer,{answer:'六只杯子',inputTokens:52,outputTokens:4})
})

test('含凭据、隐私、附件数据和内网路径的输入不外发，取消后不再发起请求',async () => {
  let calls = 0
  const request = async () => { calls++; return Response.json(payload) }
  for (const text of [key,'密钥是测试','Bearer fake','api_key=test','用户 13800000000','test@example.com',
    'file:///example','http://localhost/abc','data:image/png;base64,TEST','/run/secrets/example']) {
    assert.equal(blockedChat(text,key),true)
    assert.equal((await completeChat(key,text,[],[],signal,request)).answer,undefined)
  }
  assert.equal(blockedChat('帮我写一份密码管理规范',key),false)
  await assert.rejects(completeChat(key,'问题',[],[],AbortSignal.abort(),request))
  assert.equal(calls,0)
})

test('拒绝工具调用、空回复、截断、超限和异常响应，无自动重发，缺失用量保留未知',async () => {
  const make = (message:object, finish_reason='stop') => Response.json({choices:[{message,finish_reason}]})
  for (const bad of [make({...fixture,tool_calls:[{}]}),make({...fixture,role:'user'}),
    make({...fixture,content:' '}),make(fixture,'length'),make({...fixture,content:key}),
    make({...fixture,content:'x'.repeat(70000)}),Response.json({error:'private'},{status:429})]) {
    let calls = 0
    const result = await completeChat(key,'问题',[],[],signal,async () => { calls++; return bad })
    assert.equal(calls,1)
    assert.deepEqual(result,{inputTokens:null,outputTokens:null})
  }
  const good = await completeChat(key,'问题',[],[],signal,async () => make(fixture))
  assert.deepEqual(good,{inputTokens:null,outputTokens:null,answer:'六只杯子'})
})
