import assert from 'node:assert/strict'
import test from 'node:test'
import {solidBackgroundColor,localEdit} from '../../apps/gateway/image-edit.ts'
import {inputDigest} from '../../apps/gateway/image-builder.ts'
import {allowedImages} from '../../apps/gateway/image-agent.ts'
import type {ImageInput} from '../../packages/contracts/image.ts'

test('仅将明确的单色换底转为确定的本地参数',()=>{
  for(const [text,rgb] of [
    ['只把背景换成淡粉色，其他保持不变',[252,212,228]],['只把背景改成淡蓝色，其他保持不变',[205,235,254]],
    ['把上一张图的背景换成白色',[255,255,255]],['请将图一的底色改为 #00AbcD',[0,171,205]],
    ['换成白底',[255,255,255]],['把背景设置为白底',[255,255,255]],['只改成浅灰色背景，主体不动。',[235,235,235]],['只换蓝底',[0,0,255]],
    ['请把这张图的背景设置为米白色',[250,247,236]],
  ] as const) {
    assert.deepEqual(solidBackgroundColor(text),rgb,text)
    assert.ok(!allowedImages(text,1).includes('generate_image'),text)
  }
  for(const text of ['不要换成白底','换成白底吗？','背景换成红蓝渐变','背景换成粉色，再画朵花',
    '画一张蓝色背景海报','把车换成白色','换成白底加阴影','背景改为#11223344','把背景改成白色或黑色'])
    assert.equal(solidBackgroundColor(text),undefined,text)
})
test('本地指纹区分源图、引擎与多图输入',()=>{
  const input:ImageInput={sessionId:'s',sourceMessageId:'m',outputIndex:1,inputTypeCode:20,referenceAssetIds:['1'],instruction:'背景换成白色'}
  const edit=localEdit(input,['a'])
  assert.ok(edit)
  assert.notEqual(edit.fingerprint,inputDigest(input,['a'],true))
  assert.notEqual(edit.fingerprint,localEdit(input,['b'])?.fingerprint)
  assert.equal(localEdit({...input,referenceAssetIds:['1','2']},['a','b']),undefined)
})
