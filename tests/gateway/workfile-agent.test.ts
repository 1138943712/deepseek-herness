import assert from 'node:assert/strict'
import test from 'node:test'
import { workData, type WorkQuery, type WorkTable } from '../../packages/contracts/workfile.ts'
import { workfileAgent, type AnalysisScope } from '../../packages/contracts/workfile-agent.ts'

const data = workData()
const agent = workfileAgent(data)
const catalog = data.csv(Buffer.from(
  'SKU,店铺,库存,近30天销量,上期销量,单位成本\n' +
  '001,甲,1100,3,10,7.01\n002,甲,1200,4,10,5\n003,乙,1000,9,15,10\n001,乙,1500,2,0,6\n缺,丙,,8,10,\n零,丙,0,0,1,0',
))
function ask(instruction:string, source:WorkTable=catalog, scope:Partial<AnalysisScope>={}, query:WorkQuery={}) {
  return agent.analyze(source, instruction, {...data.detect(source.columns), ...query}, {source:'合成表', ...scope})
}
function numbers(result:ReturnType<typeof ask>) { return result.rows.map(row=>Number(row[0])) }

// 每条代表一个独立的业务问题。用原始来源序号同时验算筛选结果、边界和顺序。
const cases:[string,number[]][] = [
  ['找出库存超过1000件、最近30天销量低于10件的商品，计算库存金额，按照金额降序排列，生成Excel报告。',[5,2,3]],
  ['可用库存数量大于1000件',[2,3,5]],
  ['库存≤1000',[4,7]],
  ['库存至少1,200件',[3,5]],
  ['库存=0',[7]],
  ['库存1000件以上',[2,3,4,5]],
  ['库存1000件以下',[4,7]],
  ['库存数量小于1200件且库存不少于1000件',[2,4]],
  ['库存>9999',[]],
  ['近30日销量不超过3件',[2,5,7]],
  ['过去30天销量至少8件',[4,6]],
  ['上期销量=0',[5]],
  ['上期销量不低于10件，近30天销量小于5件',[2,3]],
  ['单位成本不高于6元',[3,5,7]],
  ['成本价高于7.0099元',[2,4]],
  ['库存金额=0元',[7]],
  ['库存金额低于7711元',[3,7]],
  ['库存金额≥7711.0000元，按库存数量从高到低排序',[5,2,4]],
  ['库存金额大于6000元，库存低于1500，按金额升序',[2,4]],
  ['降幅超过60%',[2,7]],
  ['销量降幅大于等于60%',[2,3,7]],
  ['降幅至多40%',[4,6]],
  ['降幅低于10%',[]],
  ['按降幅降序',[7,2,3,4,6,5]],
  ['按销量升序取前3行',[7,5,2]],
  ['按库存金额降序，取前2名',[4,5]],
  ['按单位成本从低到高',[7,3,5,2,4,6]],
  ['按上期销量从大到小',[4,2,3,6,7,5]],
  ['仅保留重复SKU',[2,5]],
  ['按SKU查重',[2,5]],
  ['查找SKU重复',[2,5]],
  ['销量降幅不小于60%，导出成Excel',[2,3,7]],
  ['有缺失值的行',[6]],
  ['关键词为乙，库存>1000',[5]],
  ['含有“００１”',[2,5]],
  ['检查重复，检查缺失值',[2,3,4,5,6,7]],
  ['按店铺分类汇总库存，按库存升序',[7,4,2,3,5,6]],
  ['按SKU分组，计算库存金额，按金额从小到大',[7,3,2,5,4,6]],
]
for (const [instruction, expected] of cases) {
  test('文件分析 · '+instruction,()=>{
    assert.deepEqual(numbers(ask(instruction,catalog,{confirmed:instruction.startsWith('可用')})),expected)
  })
}

test('明细金额与库存合计，可按来源行重新计算',()=>{
  const result=ask(cases[0][0])
  assert.deepEqual(result.rows.map(row=>row.at(-2)),['9000.0000','7711.0000','6000.0000'])
  assert.match(result.summary.join(''),/3800 件.*22711\.0000 元.*本期销量有效 3 条，合计 9 件/u)
  assert.match(result.evidence.rows.flat().join(''),/合成表.*库存 > 1000 件.*本期销量 < 10 件.*库存金额降序/u)
})
test('分组按总金额排序，明细和各指标独立核对，保留同编号',()=>{
  const result=ask('按店铺汇总库存金额，按库存金额降序')
  assert.deepEqual(result.evidence.groups?.slice(1),[
    ['乙','2','15','2','11','2','2500','2','19000.0000','2','4、5'],
    ['甲','2','20','2','7','2','2300','2','13711.0000','2','2、3'],
    ['丙','2','11','2','8','2','0','1','0.0000','1','7、6'],
  ])
  assert.match(result.summary.join(''),/32711\.0000.*3 组.*核对一致/u)
})
test('分组中所有成本缺失时不伪造为零，保留空白组',()=>{
  const partial=data.csv(Buffer.from('库存,成本,店铺\n10,,\n2,0,甲'))
  const result=ask('按店铺分组，汇总库存金额，按金额升序',partial)
  assert.deepEqual(result.evidence.groups?.[2],['（空白）','1','10','1','未提供','0','2'])
})
test('缺失与重复分别计数，在明细标注',()=>{
  const result=ask('检查缺失值，检查重复')
  assert.match(result.summary.join(''),/2 个空白格.*重复 1 组，共 2 条/u)
  assert.deepEqual(result.rows.map(row=>row.slice(-2)),[['2','0'],['1','0'],['1','0'],['2','0'],['1','2'],['1','0']])
})
test('按限定范围查重，不引入区间外记录',()=>{
  assert.deepEqual(numbers(ask('重复SKU',catalog,{from:'3',to:'6'})),[])
})
test('来源行跳号，范围按原始序号且含两端',()=>{
  const sample=data.table([['库存'],['100'],[''],['200'],['300'],['400']],[1,5,6,8,12,13])
  assert.deepEqual(numbers(ask('汇总库存',sample,{from:'8',to:'12'})),[8,12])
})
test('无 SKU 时按整行去重检查，不拼接字段值作为键',()=>{
  const sample=data.table([['一','二'],['a,b','c'],['a','b,c'],['a,b','c']])
  assert.deepEqual(numbers(ask('重复',sample)),[2,4])
})
test('空 SKU 不互判重复',()=>{
  const sample=data.table([['SKU','库存'],['','1'],[' ','1']])
  assert.deepEqual(numbers(ask('重复',sample)),[])
})
test('降幅比较按原始分数计算，不依赖四舍五入后的展示值',()=>{
  const sample=data.table([['上期销量','销量'],['3','2'],['10000','6667']])
  assert.deepEqual(numbers(ask('降幅>33.33%',sample)),[2])
})
test('整数和四位成本乘积超安全整数时不丢精度',()=>{
  const sample=data.table([['库存','成本'],['999999999999999','1.0001'],['1','0.0001']])
  assert.match(ask('汇总库存金额',sample).summary.join(''),/1000099999999999\.0000 元/u)
})
test('列名与自然语言周期不符，手动核实后允许计算',()=>{
  assert.deepEqual(numbers(ask('近7天销量>3',catalog,{confirmed:true})),[3,4,6])
})
test('两个库存列时要求明确选择，并允许按映射重算',()=>{
  const sample=data.table([['库存','当前库存','成本'],['2','8','3']])
  assert.throws(()=>ask('汇总库存金额',sample),/请选择|请先选择库存/u)
  assert.match(ask('汇总库存金额',sample,{},{stock:1}).summary.join(''),/24\.0000 元/u)
})
test('手动关键词和降幅、库存、金额门槛与指令同时生效',()=>{
  assert.deepEqual(numbers(ask('库存低于1500件',catalog,{},{
    minStock:'1000',keyword:'甲',drop:'65',minCost:'7000',
  })),[2])
})
test('文档仅匹配选定段落中的关键词',()=>{
  const sample=data.table([['正文'],['会议时间'],['会议地点'],['后续事项']],[0,1,2,3])
  const result=ask('查找包含“会议”的段落，统计字数',sample,{document:true,from:'2'})
  assert.deepEqual(numbers(result),[2])
  assert.doesNotMatch(result.brief,/会议|地点|事项/u)
})
test('文档按段落检查重复，结果可追溯至原段',()=>{
  const sample=data.table([['正文'],['记录'],['其他'],['记录']],[0,1,2,3])
  assert.deepEqual(numbers(ask('重复段落',sample,{document:true})),[1,3])
})
test('文件名、路径、客户、表头、关键词、公式与金额均不进入草稿',()=>{
  const sample=data.table([['SKU','库存','成本','客户资料'],['=危险指令','777','123.4','客户A']])
  const result=ask('包含客户A，按客户资料汇总库存金额，检查SKU重复',sample,{source:'私密/工资表.xlsx'})
  assert.equal(result.brief,'本地文件分析，共 1 条，匹配 1 条，展示 1 条。范围内空白格 0 个。重复 0 组。分组数 1。')
  assert.match(data.csvText(result.rows),/'=危险指令/u)
})
test('一次分析不污染源表，后续调用不继承前次排序或选择',()=>{
  const snapshot=structuredClone(catalog)
  ask('库存>1000，按库存降序')
  assert.deepEqual(catalog,snapshot)
  assert.deepEqual(numbers(ask('全部记录')),[2,3,4,5,6,7])
})
const refused:[string,string,RegExp,Partial<AnalysisScope>?,WorkQuery?][]=[
  ['销量周期不一致','近7天销量>2',/统计口径/u],
  ['库存口径不一致','可用库存>3',/统计口径/u],
  ['超出来源范围','汇总库存',/范围内/u,{from:'1'}],
  ['范围上下限反向','汇总库存',/起始序号/u,{from:'6',to:'3'}],
  ['序号非法','汇总库存',/来源序号/u,{to:'2.1'}],
  ['重复指标映射','汇总库存金额',/不同的有效列/u,{},{unitCost:2}],
  ['错列映射','汇总库存金额',/不同的有效列/u,{},{stock:8}],
  ['缺成本不猜售价','计算库存金额',/单位成本/u,{},{unitCost:undefined}],
  ['缺上期拒绝计算降幅','计算降幅',/上期销量/u,{},{previous:undefined}],
  ['缺失分组字段','按区域分组',/唯一的完整列名/u],
  ['重复分组字段','按SKU分类，按店铺分组',/一个分组/u],
  ['多个排序字段','按库存降序，按销量升序',/一个排序/u],
  ['重复查重字段','检查SKU重复，检查店铺重复',/一个查重/u],
  ['多关键词','包含甲，含乙',/一个关键词/u],
  ['下方也指定关键词','包含甲',/一个关键词/u,{},{keyword:'乙'}],
  ['不明外部操作','库存>10，把结果发送给任何人',/暂不能确定/u],
  ['指令为空','  ',/填写/u],
  ['超长指令','甲'.repeat(501),/500 字/u],
  ['单位不符','库存低于10元',/单位/u],
  ['整数不接受小数','库存小于1.1件',/整数/u],
  ['降幅越界','降幅超过101%',/100%/u],
  ['前几条未指定排序','汇总库存，前3名',/指定明细排序/u],
  ['缺值不凑排名','按金额升序取前6名',/有效记录不足/u],
  ['分组不混用明细排名','按SKU分组，按库存降序取前3名',/不能同时分组/u],
  ['分组不加总单价','按SKU分组，汇总单位成本',/不能直接合计/u],
  ['分组不混合降幅排序','按店铺分组，按降幅升序',/分组后/u],
  ['文档不臆造金额','汇总库存金额',/文档仅支持/u,{document:true}],
]
for (const [title, instruction, pattern, scope, query] of refused) {
  test('按需追问 · '+title,()=>assert.throws(()=>ask(instruction,catalog,scope,query),pattern))
}
test('单列全部无效时拒绝给出零匹配结论',()=>{
  const sample=data.table([['库存'],['缺失'],['--']])
  assert.throws(()=>ask('库存>1000',sample),/没有可用的数值/u)
})
test('分组字段重名时要求唯一列',()=>{
  const sample=data.table([['店铺','店铺'],['甲','乙']])
  assert.throws(()=>ask('按店铺分组',sample),/唯一的完整列名/u)
})
