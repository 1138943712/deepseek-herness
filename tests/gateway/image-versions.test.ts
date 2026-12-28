import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { imageOrdinal, safeImageText, selectImage } from '../../apps/gateway/image-intent.ts'
import { isImageVersions } from '../../packages/contracts/image.ts'

test('按明确成品序号编辑，禁止跨会话、混用多个来源或将数量误作序号', () => {
  const candidate = {assetId:'12',sha256:'f'.repeat(64),mode:10}
  for (const [text,index,unit] of [
    ['把第一张调亮',1,'张'],['修改第 2 张背景',2,'张'],['编辑第十版',10,'版'],
    ['第十二张改成红色',12,'张'],['在第二十一版上加一朵花',21,'版'],
  ] as const) {
    const ordinal = imageOrdinal(text)
    assert.deepEqual(ordinal,{index,unit})
    assert.ok(safeImageText(text))
    const selected = {...candidate,ordinal}
    assert.equal(selectImage(text,[selected]),selected)
    assert.equal(typeof selectImage(text,[candidate]),'string')
    assert.equal(typeof selectImage(text,[{...candidate,ordinal:{index:index+1,unit}}]),'string')
  }
  for (const text of ['第一张和第三张叠加','不要修改第一张','别用第一版','上个聊天的第1张',
    '把倒数第二张换成蓝色','用第0张改图','改第一张和上一张']) {
    assert.equal(imageOrdinal(text),undefined,text)
    assert.equal(safeImageText(text),false,text)
    assert.equal(typeof selectImage(text,[candidate]),'string',text)
  }
  for (const text of ['生成两张','把第二张改成两张','用第1张做12张海报','以第一版为基础做 two images']) {
    assert.equal(safeImageText(text),false,text)
  }
})

test('成品版本接口限定字段、时间、父版本和翻页位置', () => {
  const item = {
    taskId:randomUUID(),assetId:'12',publicId:randomUUID(),versionNo:1,parentVersionNo:null,
    createdAt:new Date().toISOString(),executionModeCode:10,
  }
  const page = {items:[item],nextCursor:null}
  assert.ok(isImageVersions(page))
  for (const patch of [{assetId:12},{createdAt:'2025-02-10'},{versionNo:0},{parentVersionNo:1},
    {executionModeCode:'10'},{publicId:'invalid'},{text:'hidden'}]) {
    assert.ok(!isImageVersions({...page,items:[{...item,...patch}]}))
  }
  assert.ok(!isImageVersions({...page,nextCursor:item.taskId}))
  assert.ok(!isImageVersions({...page,items:[item,item]}))
})
