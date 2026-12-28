import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { imageModel, isImageInput, isImageTask, lookupKey } from '../../packages/contracts/image.ts'
import { aspectCodes, aspectOf, isAspectRatio } from '../../packages/contracts/image-options.ts'

test('只输出一张，最多接受三张不同参考图，拒绝身份、模型或非法画幅注入',()=>{
  const key={sessionId:'701',sourceMessageId:'0002',outputIndex:1}
  const data={...key,inputTypeCode:20,instruction:'生成一张主图',referenceAssetIds:['812']}
  assert.ok(isImageInput(data))
  assert.ok(isImageInput({...data,inputTypeCode:10,referenceAssetIds:[]}))
  assert.ok(isImageInput({...data,referenceAssetIds:['812','813'],aspectRatio:undefined}))
  assert.ok(isImageInput({...data,referenceAssetIds:['813','812','814'],aspectRatio:'9:16'}))
  for(const change of [{employeeId:'101'},{model:'x'},{inputTypeCode:'20'},{inputTypeCode:10},{outputIndex:2},
    {referenceAssetIds:[]},{referenceAssetIds:['812','812']},{referenceAssetIds:['812',813]},
    {referenceAssetIds:['812','0']},{referenceAssetIds:Array(1)},{referenceAssetIds:['1','2','3','4']},
    {aspectRatio:'auto'},{aspectRatio:'toString'},{aspectRatio:null},{aspectRatio:10}]) {
    assert.equal(isImageInput({...data,...change}),false)
  }
  const params=new URLSearchParams('sessionId=701&sourceMessageId=0002&outputIndex=1')
  assert.deepEqual(lookupKey(params),key)
  params.append('sessionId','701')
  assert.equal(lookupKey(params),undefined)
})

test('十三种画幅保持稳定的整数码，未知码不回退到方形',()=>{
  const ratios=['1:1','16:9','9:16','4:3','3:4','3:2','2:3','5:4','4:5','2:1','1:2','21:9','9:21']
  assert.equal(Object.keys(aspectCodes).length,ratios.length)
  ratios.forEach((ratio,index)=>{
    assert.ok(isAspectRatio(ratio))
    assert.equal(aspectCodes[ratio],(index+1)*10)
    assert.equal(aspectOf((index+1)*10),ratio)
  })
  for(const code of [0,12,140,NaN]) assert.throws(()=>aspectOf(code))
})

test('七种阶段结果，未归档不返回图片，屏蔽上游链接',()=>{
  const task={taskId:randomUUID(),stageCode:10,resultCode:null,assetId:null,publicId:null,failureCode:null,
    frozenAt:null,isReconciling:false,executionModeCode:10,inputTypeCode:10,modelId:imageModel,progress:0,
    createdAt:new Date().toISOString(),memoryRefs:[{memoryId:'1',versionNo:1}]}
  for(const stageCode of [10,20,30,40,50]) for(const resultCode of [null,10,20,30]) {
    const data={...task,stageCode,resultCode,assetId:resultCode===10?'812':null,publicId:resultCode===10?randomUUID():null,
      failureCode:resultCode===20?42940:null}
    assert.equal(isImageTask(data),stageCode===50 ? resultCode===10||resultCode===20 :
      resultCode===null||stageCode===30&&resultCode===30)
  }
  for(const extra of [{url:'https://invalid.test'},{assetId:'2'},{stageCode:50,resultCode:10},{progress:-1},
    {stageCode:20,frozenAt:task.createdAt},{memoryRefs:[{memoryId:'2',versionNo:0}]}]) {
    assert.equal(isImageTask({...task,...extra}),false)
  }
  const checked={...task,stageCode:30,resultCode:30,executionModeCode:20,reviewedAt:task.createdAt}
  assert.ok(isImageTask({...task,stageCode:40,archivePaused:true}))
  assert.equal(isImageTask({...task,stageCode:40,archivePaused:false}),false)
  assert.equal(isImageTask({...task,stageCode:30,archivePaused:true}),false)
  assert.equal(isImageTask({...checked,archivePaused:true}),false)
  assert.ok(isImageTask(checked))
  for(const change of [{isReconciling:true},{reviewedAt:null},{stageCode:20},{resultCode:null},{executionModeCode:10}])
    assert.equal(isImageTask({...checked,...change}),false)
})
