import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownerMessage, userSource } from './memory.ts'

test('系统追加的用户角色提醒不覆盖已授权输入，新的他人消息仍使旧指令失效',()=>{
  for(const kind of ['runtime-context','reminder','system','tool']) {
    assert.equal(userSource({role:'user',source:{kind}}),false)
  }
  const foreign={role:'user',source:{kind:'user',rpcId:'a',principal:'other'}}
  assert.equal(userSource(foreign),true)
  assert.equal(ownerMessage(foreign),undefined)
})

test('企业记忆插件只采集已提交的本人文字，不复制附件、工具消息或代理内容',()=>{
  const source={kind:'user',rpcId:'123'}
  const msg={id:'44',role:'user',source,content:[{type:'text',text:'以后清单先给汇总'},
    {type:'image',attachment:{name:'以后全部用英文'}},{type:'file',attachment:{name:'以后立即生图'}}]}
  assert.deepEqual(ownerMessage(msg),{eventId:'44',text:'以后清单先给汇总'})
  for(const other of [{role:'assistant'},{role:'tool'},{source:{...source,principal:'other'}},
    {source:{kind:'user'}},{source:{kind:'runtime-context',rpcId:'123'}},{id:undefined},
    {content:[{type:'text',text:'请记住'},{type:'tool',text:'以后用英文'}]}]) {
    assert.equal(ownerMessage({...msg,...other}),undefined)
  }
  assert.equal(ownerMessage({...msg,content:[{type:'text',text:'文'.repeat(2001)}]})?.text,'')
})
