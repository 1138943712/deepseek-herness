import assert from 'node:assert/strict'
import test from 'node:test'
import { completeChat } from '../../apps/gateway/deepseek-chat.ts'
import { allowedImages, type ImageTool } from '../../apps/gateway/image-agent.ts'
import type { ToolContext } from '../../apps/gateway/chat-tools.ts'

const first:ToolContext={access:'list',messages:[]}
const call=(name:string,args='{}')=>({id:'call_12',type:'function',function:{name,arguments:args}})
const draft='画一张水彩插画，海面上的蓝色帆船'
async function model(text:string,calls:unknown[],context=first,selected?:string) {
  const imageTools=allowedImages(text,1,selected)
  return completeChat('fixture-only',text,[],[],AbortSignal.timeout(1000),async(_,options)=>{
    const body=JSON.parse(String(options?.body))
    assert.equal(body.tool_choice,'auto')
    const expected=context===first?imageTools:[]
    if(expected.length) assert.deepEqual(body.tools.map((t:{function:{name:string}})=>t.function.name),expected)
    for (const name of ['generate_image','edit_image','analyze_image'] as ImageTool[]) {
      const spec=body.tools.find((tool:{function:{name:string}})=>tool.function.name===name)
      assert.equal(!!spec,expected.includes(name))
      if(spec) assert.deepEqual(spec.function.parameters,{type:'object',properties:{},additionalProperties:false})
    }
    if(selected) assert.ok(!String(options?.body).includes(selected))
    return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:calls}}]})
  },1,{...context,imageTools})
}

test('图片工具只接受本轮单个原生调用，模型无权指定提示词、员工或素材',async()=>{
  for(const [question,name,asset] of [[draft,'generate_image'],['把上一张图的背景换成蓝色','edit_image'],
    ['识别上一张图的颜色','analyze_image'],['保留轮廓，改成绿色','edit_image','8427']] as const) {
    assert.deepEqual((await model(question,[call(name)],first,asset)).image,{id:'call_12',name})
  }
  const generate=call('generate_image')
  for(const calls of [[generate,generate],[generate,call('list_recent_images')],[{...generate,id:'a b'}],
    [call('generate_image','{"prompt":"new"}')],[call('edit_image','{"employee":101}')],
    [call('analyze_image','{"assetId":1}')],[call('generate_image','null')],[call('fake')]]) {
    const reply=await model(draft,calls)
    assert.equal(reply.image,undefined)
    assert.equal(reply.tools,undefined)
  }
  assert.equal((await model(draft,[generate],first,'6543')).image,undefined)
})

test('查图续步、明确拒绝、进度、教程及多图不能被模型升级为生图',async()=>{
  for(const text of ['不要生图','这张图进度如何','画两张猫图','给我写生图提示词','怎么画小猫','不要看图片，只聊聊天']) {
    assert.ok(!allowedImages(text,1).some(name=>name!=='analyze_image'),text)
  }
  for(const context of [{...first,follow:true},{access:[1] as const,messages:[
    {role:'tool' as const,tool_call_id:'list',content:'{}'}]}]) {
    const result=await model(draft,[call('generate_image')],context)
    assert.equal(result.image,undefined)
  }
})

test('看图和编辑不先查列表，问主体和颜色不能触发改图',async()=>{
  const question='识别上一张图里的主体和颜色'
  assert.deepEqual(allowedImages(question,1),['analyze_image'])
  for (const name of ['edit_image','list_recent_images']) {
    const result=await model(question,[call(name)])
    assert.equal(result.image,undefined)
    assert.equal(result.tools,undefined)
  }
  assert.deepEqual(allowedImages('上一张图生成好了吗？',1),[])
})

test('寒暄不开放图片工具，连续修正不能降级为新建作品',()=>{
  for(const question of ['你好','好的，谢谢！','你是谁','OK']) assert.deepEqual(allowedImages(question,2),[])
  for(const question of ['再浅一点','颜色再淡些','只换背景','稍微亮一点']) {
    assert.deepEqual(allowedImages(question,2),['edit_image'])
  }
  assert.ok(allowedImages('画一个水杯',2).includes('generate_image'))
})
