import assert from 'node:assert/strict'
import { test } from 'node:test'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { needsTaskHistory, parseTask } from '../../apps/gateway/task-context.ts'
import { validateTaskAnswer } from '../../apps/gateway/task-validation.ts'

const order='甲2盒，甲3盒'

test('组合汇总与查重的口语追问沿用本人清单并同时交付两项结果',()=>{
  for(const text of ['只给汇总，顺带查重','只给汇总，顺便查重']) {
    assert.equal(intentRoute(text),'task')
    assert.equal(needsTaskHistory(text),true)
    const task=parseTask([order,text])
    assert.ok(task && !task.clarify)
    assert.equal(validateTaskAnswer(text,task.input,'').answer,'合计5盒。\n原始清单重复项为甲（盒） 第1、2行。')
  }
})

test('显式继续订单区分清单历史与个人偏好，禁读或缺少清单时提示提供数据',()=>{
  for(const text of ['继续上一个订单','请接着刚才的清单','不要读我的偏好。继续上一笔订单']) {
    assert.equal(intentRoute(text),'task')
    assert.equal(needsTaskHistory(text),true)
    assert.deepEqual(parseTask([order,text])?.input.rows,parseTask([order])?.input.rows)
    assert.match(parseTask([text])?.clarify??'',/提供完整清单/u)
  }
  for(const text of ['不要读历史。继续上一个订单','只读本条消息，继续上一份清单','不要读历史。只给汇总，顺带查重']) {
    assert.equal(intentRoute(text),'task')
    assert.equal(needsTaskHistory(text),false)
    const task=parseTask([order,text])
    assert.deepEqual(task?.input.rows,[])
    assert.match(task?.clarify??'',/提供完整清单/u)
  }
})

test('含续接或查重字样的闲聊、教程和转述不能带出清单历史',()=>{
  for(const text of ['继续上一个话题','继续上一个订单的支付','讲讲顺带查重的算法原理',
    '顺便查重教程','帮我检查论文，顺便查重','他说继续上一个订单','“只给汇总，顺带查重”','同事说不要读历史。继续上一个订单']) {
    assert.equal(intentRoute(text),'chat',text)
    assert.equal(needsTaskHistory(text),false,text)
    assert.equal(parseTask([order,text]),undefined,text)
  }
})
