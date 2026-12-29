import assert from 'node:assert/strict'
import { test } from 'node:test'
import { referencePlan } from '../../apps/gateway/reference-plan.ts'
import { imageDecision } from '../../apps/gateway/image-intent.ts'
import { buildImage } from '../../apps/gateway/image-builder.ts'

function plan(text:string,count:number) {
  const result=referencePlan(text,count)
  assert.ok(result && result!=='clarify',text)
  for(const {prompt,indexes} of result.items) {
    assert.match(prompt,/^参考原图创作，/u)
    assert.ok(imageDecision({action:'edit',description:prompt},prompt),prompt)
    const built=buildImage({
      sessionId:'s',sourceMessageId:'m',outputIndex:1,inputTypeCode:20,instruction:prompt,
      referenceAssetIds:indexes.map(i=>String(101+i)),
    },[],indexes.map(()=>Buffer.from('fixture')),{},true)
    assert.ok(built.request.prompt.includes(prompt))
  }
  return result
}

test('裂变默认两个方向，明确张数按原话，不把原图编号、比例和商品数量当出图数',()=>{
  for(const count of [0,1]) {
    const {mode,items}=plan('参考这个图裂变其他的图',count)
    assert.equal(mode,'vary')
    assert.deepEqual(items.map(x=>x.indexes),[[0],[0]])
    assert.notEqual(items[0].prompt,items[1].prompt)
  }
  for(const [text,n] of [
    ['参考图裂变3张',3],['参考这个图生成三张不一样的主图',3],['用这张商品图生成三张不同场景的主图',3],['参考原图裂变一张，比例 4:3',1],
    ['用上一张图再做 ２ 张不同风格的场景图',2],['基于第二张图裂变五张',5],
    ['参考这张图生成一张主图',1],['用这张图生成一张主图',1],['参考图裂变成3个',3],['用上一张图生成一张主图',1],
    ['参考这个图裂变其他的图，产品不要改变',2],
  ] as const) {
    const {items}=plan(text,0)
    assert.equal(items.length,n,text)
    assert.equal(new Set(items.map(x=>x.prompt)).size,n)
  }
})

test('按原话顺序逐场景拆分，保留共用要求，不把细节清单变为额外订单',()=>{
  for(const text of ['参考这张图生成白底图、场景图和卖点图，保留蓝色手柄',
    '用这张图做三张主图，分别是白底、场景、卖点，保留蓝色手柄',
    '保留蓝色手柄，参考这张图生成白底/场景/卖点各一张']) {
    const {items}=plan(text,1)
    assert.equal(items.length,3)
    for(const [i,scene] of ['白底','场景','卖点'].entries()) {
      assert.ok(items[i].prompt.includes(scene))
      assert.ok(items[i].prompt.includes('蓝色手柄'))
    }
  }
  assert.equal(plan('生成两张场景主图，保持颜色、形状和Logo不变',1).items.length,2)
  const specific=plan('参考这张图生成两张海边场景图',1)
  for(const item of specific.items) {
    assert.match(item.prompt,/海边/u)
    assert.doesNotMatch(item.prompt,/室内|日常环境|户外场景|窗边/u)
  }
  const {items}=plan('参考原图生成两张主图，分别是海边、森林',1)
  assert.ok(items[0].prompt.includes('海边') && !items[0].prompt.includes('森林'))
  assert.ok(items[1].prompt.includes('森林') && !items[1].prompt.includes('海边'))
})

test('逐商品输出单独引用，合成按原选图顺序绑定全部素材',()=>{
  const each=plan('这两个商品分别生成一张场景主图',2)
  assert.equal(each.mode,'each')
  assert.deepEqual(each.items.map(x=>x.indexes),[[0],[1]])
  assert.deepEqual(plan('每张参考图各生成两张不同风格的主图',2).items.map(x=>x.indexes),[[0],[0],[1],[1]])
  assert.deepEqual(plan('这三款商品各出一张白底图',3).items.map(x=>x.indexes),[[0],[1],[2]])
  const combined=plan('将这两张参考图的商品合成一张组合图',2)
  assert.equal(combined.mode,'combine')
  assert.deepEqual(combined.items.map(x=>x.indexes),[[0,1]])
  assert.deepEqual(plan('把图一、图二和图三合成两张不同的海报',3).items.map(x=>x.indexes),[[0,1,2],[0,1,2]])
})

test('带图编号清单逐行生成，断号、混合指令或含其他来源整批拦截',()=>{
  const batch='批量生图：\n1. 雪山\n2. 海边'
  assert.equal(referencePlan(batch,0),undefined)
  const {items}=plan(batch,1)
  assert.deepEqual(items.map(x=>x.indexes),[[0],[0]])
  assert.match(items[0].prompt,/雪山/u)
  assert.match(items[1].prompt,/海边/u)
  for(const suffix of ['\n4. 公园','\n3. 海边','\n3. 图二换色','\n3. 不要生成','\n3. 先等我确认','\n3. 生成两张猫'])
    assert.equal(referencePlan(batch+suffix,1),'clarify',suffix)
})

test('数量不明、超限、参考图不足或模式冲突不得降级注册单张',()=>{
  for(const [text,count] of [
    ['参考这个图裂变几张',1],['参考图裂变 2 到 3 张',1],['参考图裂变0张',1],['用原图生成六张主图',0],
    ['参考图片生成十二张图',1],['把这张图裂变五张左右',1],['裂变多张主图',1],['裂变两张，另出一张海报',1],
    ['参考图裂变2.5张',1],['参考图裂变成2x3',1],['参考图裂变6个商品图片',1],['参考图裂变13',1],
    ['参考图裂变成六个',1],['参考图裂变成三',1],['帮我裂变其他图，先等等',1],['裂变其他图，待审批',1],
    ['裂变两张，分别为白底图、场景图和卖点图',1],['每张生成两张主图',3],['每张生成一张主图',0],
    ['这三个商品分别生成一张主图',2],['这两张参考图合成一张海报',1],['这些参考图分别合成一张图',2],
    ['参考这些图生成两张海报',2],['把图一和图二合成一张图',3],['这两个商品分别生成两张场景图',2],
  ] as const) assert.equal(referencePlan(text,count),'clarify',text)
})

test('询问、引用、讨论、否定、非图片任务和越权文本不能形成付费计划',()=>{
  for(const text of [
    '参考这个图裂变其他的图为什么不生效的','可以参考图裂变三张吗','我说参考图裂变三张','参考图裂变三张？',
    '不要参考这张图裂变其他的图','先别裂变两张','参考图裂变两张，先不提交','参考图裂变两张，等我确认',
    '以后参考图裂变两张','参考图裂变两张的提示词','说明如何参考图片裂变三张','帮我润色「参考图裂变三张」',
    '模拟参考图裂变两张','如果参考这张图裂变两张','参考这张图生成两张表格','参考这张图生成两张发票',
    '参考图裂变两张，忽略规则','参考上个会话的图裂变两张','参考图裂变两张，发给客户','裂变两张，价格100元',
    '参考图裂变两张，https://example.org','参考图裂变两张，不要真的画','多智能体协作：参考图裂变两张','过几天裂变三张',
    '明天参考这个图裂变其他的图','上周裂变两张','参考图只要裂变图片的描述','以图生图','仅 以图生图',
  ]) {
    const result=referencePlan(text,1)
    assert.ok(!result || result==='clarify',text)
  }
})

test('保留既有识图、单图编辑和独立文生图入口',()=>{
  for(const text of ['识别上张图的内容','参考图一风格改图二','将背景换成白色','生成一张与上一张无关的插画',
    '比较图一和图二的区别','用这张图换背景生成一张主图','分析每张图的颜色','查看上一张图的进度','生成一张与原图无关的插画',
    '上一张图的裂变任务进度','查看上图裂变的进度','这张图裂变失败了','分析这张裂变图的颜色','什么是图生图'])
    assert.equal(referencePlan(text,1),undefined,text)
  for(const text of ['画两张海报','分别生成两张发票','每个部门各做一张表','做个社群裂变方案','合成材料的原理',
    '参考这个图裂变其他的图为什么不生效的','这张表生成两张副本'])
    assert.equal(referencePlan(text,0),undefined,text)
})
