import assert from 'node:assert/strict'
import test from 'node:test'
import { selection,originalRatio } from '../../apps/gateway/image-selection.ts'
import { allowedImages } from '../../apps/gateway/image-agent.ts'

test('附件和比例按顺序解出，指代当前参考，不把第二张误当两张成品',()=>{
  const result=selection('【参考图 #3】【参考图 #1】【比例 16:9】把第一张图和第二张图合成一张画')
  assert.deepEqual(result,{instruction:'把图一和图二合成一张画',selected:'3',additional:['1'],aspectRatio:'16:9'})
  assert.deepEqual(allowedImages(result.instruction,1,result.selected,result.additional?.length),['generate_from_reference'])
  assert.equal(selection('画一张 3：4 海报').aspectRatio,'3:4')
  assert.equal(originalRatio(1024,768),'4:3')
  assert.equal(originalRatio(640,601),'1:1')
  assert.equal(selection('下午 12:05 开会').error,undefined)
})
test('参考冲突、重复、超量、无效画幅和多图用途不明确时不发单',()=>{
  for(const s of ['【参考图 #1】【参考图 #1】换背景','【参考图 #1】【参考图 #2】【参考图 #3】【参考图 #4】改图',
    '【参考图 #1】【参考图 #2】改第三张','【比例 5:7】改图','【比例 3:4】画一张 4:3 海报','【参考图 #1】','请画画【比例 4:3】'])
    assert.ok(selection(s).error,s)
  const multi=selection('【参考图 #1】【参考图 #2】生成两张海报')
  assert.deepEqual(allowedImages(multi.instruction,1,multi.selected,multi.additional?.length),[])
})

const first='【参考图 #701】'
const pair=first+'【参考图 #702】'
const all=pair+'【参考图 #703】'

test('画面比例与海报上的时刻、比分和引号内容分别处理',()=>{
  for(const text of ['海报上的活动改成 19:30 开始','海报写上早上 9:16 开抢','海报标题写上 4:3',
    '画一张海报，标题是“16:9 与 4:3”','请看这张海报，今晚20：00开抢','这场比赛的比分是 2:1']) {
    const result=selection(text)
    assert.equal(result.error,undefined,text)
    assert.equal(result.aspectRatio,undefined,text)
    assert.equal(result.instruction,text)
  }
  for(const text of ['画一张 4:3 的海报，写上今晚 20:00 开抢','把海报画幅改为 ４：３，副标题写上 09:16',
    '【比例 4:3】海报上的文字换成“比例 5:7”','4:3 横版海报，标注比分 2:1',pair+'画一张4:3海报，标题是「图三 9:16」']) {
    assert.equal(selection(text).aspectRatio,'4:3',text)
  }
  assert.equal(selection('画一张9:16海报').aspectRatio,'9:16')
  for(const text of ['画一张 5:7 海报','画一张8:12的海报','画幅比例 19:30','【比例 16:9】海报宽高比 4:3','【比例 4:3】改成 5:7'])
    assert.ok(selection(text).error,text)
})

test('附件图号采用相同校验，超量、混用或主图矛盾时在本地停止',()=>{
  for(const [prefix,names] of [[first,['图二','图2','第2张图','第三幅','第 ２ 张']],
    [pair,['图三','图 3','第三张','图片３','图0','第十张','图十二','图一二','图33']],
    [all,['图四','图 4','图零']]] as const) {
    for(const name of names) assert.ok(selection(prefix+'只把'+name+'换成蓝底').error,name)
  }
  for(const request of ['以图一为主，以图二为主','将图一和图二都作为主图','以图二为主，把图一背景换成红色',
    '不用图一为主图','图一和图二分别都设为主图','改第三版','把上一张改成粉色','别改图二','不用参考图一，改图二'])
    assert.ok(selection(pair+request).error,request)
  assert.equal(selection(first+'改第一张图的颜色').instruction,'改图一的颜色')
  assert.equal(selection(pair+'把图一和图二合成一张').selected,'701')
  assert.equal(selection(pair+'分析图二和图一的区别').selected,'701')
  assert.equal(selection(pair+'分析以图二为主的海报构图').selected,'701')
  assert.equal(selection(pair+'主图配色改成图二').selected,'701')
  assert.equal(selection(pair+'生成一张主图 4:3').aspectRatio,'4:3')
})

test('选定编辑底图时重排父素材及图号，其他参考图顺序和字面标题保持不变',()=>{
  for(const [input,expected] of [
    ['以图二为主，参考图一风格','以图一为主，参考图二风格'],
    ['把图二背景换成图一','把图一背景换成图二'],
    ['参考图一风格改图二','参考图二风格改图一'],
    ['用图一的背景替换图2的背景','用图二的背景替换图一的背景'],
    ['把第二张的标题换成“图三 4:3”，参考图一','把图一的标题换成“图三 4:3”，参考图二'],
    ['以图２为主图，写上「图三」和"第3张"','以图一为主图，写上「图三」和"第3张"'],
  ]) assert.deepEqual(selection(pair+input),{
    instruction:expected,selected:'702',additional:['701'],aspectRatio:undefined,
  },input)
  assert.deepEqual(selection(all+'【比例 16:9】以第3张为底图，参考图一的配色和图二的构图'),{
    instruction:'以图一为底图，参考图二的配色和图三的构图',selected:'703',additional:['701','702'],aspectRatio:'16:9',
  })
})

test('会话成品序号未选择附件时保留历史定位，不能把图三当作最新图',()=>{
  assert.equal(selection('修改图三背景').instruction,'修改第三张图背景')
  assert.equal(selection('把第二版改成蓝底').instruction,'把第二版改成蓝底')
  assert.equal(selection('把第二张图换成白底').instruction,'把第二张图换成白底')
  assert.ok(selection('用图二的背景替换图一的背景').error)
  assert.equal(selection('请帮我生图一次').instruction,'请帮我生图一次')
  assert.equal(selection('画一张插画，文字是“图三”').instruction,'画一张插画，文字是“图三”')
})
