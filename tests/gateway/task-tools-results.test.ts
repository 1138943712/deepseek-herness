import assert from 'node:assert/strict'
import test from 'node:test'
import type { TaskInput, TaskRow } from '../../packages/contracts/task-tools.ts'
import { runTaskTool } from '../../apps/gateway/task-tools.ts'
import { validateTaskAnswer } from '../../apps/gateway/task-validation.ts'

function row(label:string,quantity:string,unit='盒',group?:string):TaskRow {
  return {label,quantity,unit,...group?{group}:{}}
}

const a=row('甲','17'), b=row('乙','29'), c=row('丙','5')
const order={rows:[a,b]}
const mixed={rows:[a,b,row('丁','2','件')]}
const sorted={rows:[c,a,b]}
const repeated={rows:[a,b,a]}
const comparison={rows:[a,b],compare:[row('乙','25'),row('丙','12')]}
const groups={rows:[row('咖啡','3','袋','甲店'),row('茶','5','袋','甲店'),row('茶','4','袋','乙店')]}
const expected='合计46盒。\n甲17盒，乙29盒。'

test('清单顺序沿用偏好，单轮明确要求优先，不更改原始行顺序',()=>{
  const details='甲17盒，乙29盒。\n合计46盒。'
  assert.deepEqual(validateTaskAnswer('整理',order,expected,'summary'),{answer:expected,corrected:false,verified:true})
  for(const text of ['先给汇总','总计在前','先展示合计']) {
    assert.equal(validateTaskAnswer(text,order,details,'details').answer,expected)
  }
  for(const text of ['先列明细','先给明细','汇总放最后','明细在前']) {
    assert.equal(validateTaskAnswer(text,order,expected,'summary').answer,details)
  }
  assert.equal(validateTaskAnswer('整理',order,expected,'details').answer,details)
})
for(const [fault,draft] of [
  ['合计错误','合计45盒。\n甲17盒，乙29盒。'],
  ['漏项','合计46盒。\n甲17盒。'],
  ['漏总数','甲17盒，乙29盒。'],
  ['多余明细','合计46盒。\n甲17盒，乙29盒，丙1盒。'],
  ['重复明细','合计46盒。\n甲17盒，乙29盒，乙29盒。'],
  ['重复合计','合计46盒。\n甲17盒，乙29盒。\n合计46盒。'],
  ['调包数量','合计46盒。\n甲29盒，乙17盒。'],
  ['错误单位','合计46盒。\n甲17件，乙29盒。'],
  ['负号','合计46盒。\n甲-17盒，乙29盒。'],
  ['多余数字','合计146盒。\n甲17盒，乙29盒。'],
  ['错误拆分数字','合计4 6盒。\n甲1 7盒，乙29盒。'],
  ['附带无关行动',expected+' 已经扣款。'],
  ['调换顺序','合计46盒。\n乙29盒，甲17盒。'],
  ['捏造核实结果','已经核实无误'],
  ['模型提前停止',''],
]) test('交付前根据用户原文完整重算，纠正'+fault,()=>{
  assert.deepEqual(validateTaskAnswer('整理清单',order,draft),{answer:expected,corrected:true,verified:true})
})
test('只问总数不额外展示明细，即使有顺序偏好也不加明细',()=>{
  assert.equal(validateTaskAnswer('只给总数',order,expected,'details').answer,'46盒')
  assert.equal(validateTaskAnswer('只要结果',order,expected,'summary').answer,'46盒')
  assert.equal(validateTaskAnswer('只给明细',order,expected,'summary').answer,'甲17盒，乙29盒。')
})
test('混合单位按单位汇总，未指定单位与已指定单位不能相加',()=>{
  assert.equal(validateTaskAnswer('只给合计',mixed,'48盒').answer,'46盒，2件')
  const missing={rows:[a,row('乙','29','')]}
  assert.deepEqual(runTaskTool('aggregate_data',missing,'统计'),{
    count:2,totals:[{unit:'盒',count:1,quantity:'17'},{unit:'',count:1,quantity:'29'}],
  })
})
test('分组统计时区分店铺和品名，同名跨店不会识别为重复项',()=>{
  const common={unit:'袋',count:2,quantity:'8'}
  assert.deepEqual(runTaskTool('aggregate_data',groups,'按店铺分组'),{
    count:3,totals:[{unit:'袋',count:3,quantity:'12'}],
    groups:[{group:'甲店',...common},{group:'乙店',unit:'袋',count:1,quantity:'4'}],
  })
  assert.deepEqual(runTaskTool('aggregate_data',groups,'按品名分组'),{
    count:3,totals:[{unit:'袋',count:3,quantity:'12'}],
    groups:[{group:'咖啡',unit:'袋',count:1,quantity:'3'},{group:'茶',unit:'袋',count:2,quantity:'9'}],
  })
  assert.deepEqual(runTaskTool('find_duplicates',groups,'查重'),{duplicates:[]})
})
test('小数平均与占比保持十进制精度，重复小数只在最终展示时舍入',()=>{
  const values={rows:[row('甲','0.1','元'),row('乙','0.2','元')]}
  assert.deepEqual(runTaskTool('aggregate_data',values,'平均数和占比'),{
    count:2,totals:[{unit:'元',count:2,quantity:'0.3',average:'0.15',averageRounded:false}],
    shares:[{...values.rows[0],percent:'33.33333333',rounded:true},{...values.rows[1],percent:'66.66666667',rounded:true}],
  })
  assert.match(validateTaskAnswer('平均数和占比',values,'0').answer,/平均0\.15元。[\s\S]*占比约 33\.33333333%/u)
  assert.equal(validateTaskAnswer('只要平均数',order,'0').answer,'平均23盒。')
})
test('同单位汇总为零时不伪造占比',()=>{
  const rows=[row('甲','3'),row('乙','-3')]
  assert.deepEqual(runTaskTool('aggregate_data',{rows},'占比'),{
    count:2,totals:[{unit:'盒',count:2,quantity:'0'}],shares:rows.map(r=>({...r,percent:null})),
  })
  assert.match(validateTaskAnswer('生成占比表格',{rows},'').answer,/总量为零，无法计算/u)
})
test('一次最多一百行，合计超过单项位数后仍然精确',()=>{
  const rows=Array.from({length:100},(_,i)=>row('样例'+i,'999999999999999999.99999999'))
  assert.equal(validateTaskAnswer('只给合计',{rows},'').answer,'99999999999999999999.999999盒')
  const output=runTaskTool('aggregate_data',{rows},'平均和占比')
  assert.ok('totals' in output)
  assert.deepEqual(output.totals,[{
    unit:'盒',quantity:'99999999999999999999.999999',count:100,average:'999999999999999999.99999999',averageRounded:false,
  }])
  assert.ok('shares' in output && Array.isArray(output.shares))
  assert.equal(output.shares.length,100)
  assert.equal(output.shares.at(-1)?.percent,'1')
})
test('查重给出原始行号，只有明确去重才移除同值重复项',()=>{
  assert.deepEqual(runTaskTool('find_duplicates',repeated,'数量降序，查重'),{
    duplicates:[{label:'甲',unit:'盒',positions:[1,3],quantities:['17','17']}],
  })
  assert.match(validateTaskAnswer('查重',repeated,'').answer,/合计63盒。[\s\S]*甲17盒，乙29盒，甲17盒。[\s\S]*第1、3行/u)
  assert.match(validateTaskAnswer('请去重',repeated,'').answer,/合计46盒。[\s\S]*已去除/u)
  assert.equal(validateTaskAnswer('不要去重',repeated,'').answer,'合计63盒。\n甲17盒，乙29盒，甲17盒。')
})
test('两组对比按名称和单位对齐，缺项没有差额且不会擅自归零',()=>{
  assert.deepEqual(runTaskTool('compare_data',comparison,'比较两组'),{changes:[
    {label:'甲',unit:'盒',before:'17',after:null,delta:null},
    {label:'乙',unit:'盒',before:'29',after:'25',delta:'-4'},
    {label:'丙',unit:'盒',before:null,after:'12',delta:null},
  ]})
  const answer=validateTaskAnswer('比较两组并生成表格',comparison,'甲减少17盒')
  assert.ok(answer.verified)
  assert.match(answer.answer,/\| 甲 \| 盒 \| 17 \| 缺项 \| 缺项 \|/u)
  assert.match(answer.answer,/\| 乙 \| 盒 \| 29 \| 25 \| -4 \|/u)
  assert.match(answer.answer,/\| 丙 \| 盒 \| 缺项 \| 12 \| 缺项 \|/u)
})
test('对比时同名同单位先求和，异单位保持分离',()=>{
  const input={rows:[a,a],compare:[row('甲','29'),row('甲','1','件')]}
  assert.deepEqual(runTaskTool('compare_data',input,'对比'),{changes:[
    {label:'甲',unit:'盒',before:'34',after:'29',delta:'-5'},
    {label:'甲',unit:'件',before:null,after:'1',delta:null},
  ]})
})

for(const [text,rows] of [
  ['按数量升序',[c,a,b]],
  ['从大到小',[b,a,c]],
  ['由少到多',[c,a,b]],
  ['取前2条',[b,a]],
  ['取最小2条',[c,a]],
  ['取最大1项',[b]],
  ['保留数量>=17盒',[a,b]],
  ['数量≤17',[c,a]],
  ['数量=17',[a]],
  ['低于17',[c]],
  ['数量>17',[b]],
  ['数量大于等于5盒且小于29盒',[c,a]],
  ['不少于17，降序',[b,a]],
  ['不超过17，升序',[c,a]],
  ['小于0盒',[]],
] as const) test('按要求筛选和排列 '+text,()=>{
  assert.deepEqual(runTaskTool('sort_filter',sorted,text),{count:rows.length,rows})
})
test('排序数量相同保留原行序，筛选之后才计算合计和百分比',()=>{
  const tie=row('丁','17')
  const src={rows:[c,a,b,tie]}
  assert.deepEqual(runTaskTool('sort_filter',src,'数量降序'),{count:4,rows:[b,a,tie,c]})
  assert.deepEqual(runTaskTool('aggregate_data',src,'数量=17，统计占比'),{
    count:2,totals:[{unit:'盒',count:2,quantity:'34'}],
    shares:[{...a,percent:'50',rounded:false},{...tie,percent:'50',rounded:false}],
  })
  assert.deepEqual(src.rows,[c,a,b,tie])
})
test('混合单位指定筛选单位时只保留该单位，分单位排序时不跨单位比较',()=>{
  assert.deepEqual(runTaskTool('sort_filter',mixed,'数量>=1件'),{count:1,rows:[mixed.rows[2]]})
  assert.deepEqual(runTaskTool('sort_filter',mixed,'分单位降序'),{count:3,rows:[b,a,mixed.rows[2]]})
})
test('空筛选不制造原清单合计或不存在的单位',()=>{
  assert.deepEqual(validateTaskAnswer('不低于100',order,expected),{
    answer:'没有符合筛选条件的项目。',corrected:true,verified:true,
  })
})
test('复算结果和表格与相同参数工具一致，货号末尾的数字不与数量连写',()=>{
  const src={rows:[row('A-8','2.50','元'),row('A-10','3','元')]}
  const query='按数量降序，生成表格'
  const answer='合计5.5元。\n\n| 项目 | 数量 | 单位 |\n| --- | --- | --- |\n| A-10 | 3 | 元 |\n| A-8 | 2.5 | 元 |'
  assert.deepEqual(runTaskTool('generate_table',src,query),{table:answer.split('\n\n')[1]})
  assert.deepEqual(validateTaskAnswer(query,src,'A102元'),{answer,corrected:true,verified:true})
  assert.deepEqual(validateTaskAnswer(query,src,answer),{answer,corrected:false,verified:true})
  assert.match(validateTaskAnswer('整理清单',src,'').answer,/A-8 2\.5元/u)
  assert.deepEqual(runTaskTool('validate_result',src,query),{
    sourceCount:2,duplicateCount:0,count:2,totals:[{unit:'元',quantity:'5.5',count:2}],
  })
})

const uncertain:[string,TaskInput,RegExp][]=[
  ['按数量降序',mixed,/不同单位/u],
  ['筛选数量>=2',mixed,/指定单位/u],
  ['筛选大于3箱',order,/单位/u],
  ['筛选清单',order,/筛选条件/u],
  ['大于20或小于10',order,/分别说明/u],
  ['取前0名',order,/正整数/u],
  ['去重',{rows:[a,row('甲','18')]},/保留哪一条/u],
  ['对比清单',order,/两组/u],
  ['统计',{rows:[]},/完整清单/u],
  ['整理',{rows:[row('甲','5e2')]},/完整清单/u],
]
for(const [text,src,hint] of uncertain) test('无法核实则澄清，不采信模型的猜测 '+text,()=>{
  const reply=validateTaskAnswer(text,src,'虚构确认总计99箱')
  assert.equal(reply.verified,false)
  assert.equal(reply.corrected,false)
  assert.match(reply.answer,hint)
  assert.doesNotMatch(reply.answer,/虚构|99/u)
})

test('普通清单答复逐项核实后保留正确排版，不把格式变化误报为纠错',()=>{
  const draft='**合计 46 盒**\n\n甲：17 盒\n乙：29 盒'
  assert.deepEqual(validateTaskAnswer('整理',order,draft),{answer:draft,corrected:false,verified:true})
  assert.equal(validateTaskAnswer('整理',order,draft.replace('17','1 7')).corrected,true)
})
test('只输出数字时单一单位可省略，混合单位仍清楚区分',()=>{
  assert.equal(validateTaskAnswer('只输出数字',order,'').answer,'46')
  assert.equal(validateTaskAnswer('只输出数字',mixed,'').answer,'46盒，2件')
})
test('只给表格不重复汇总，存在相互矛盾的要求时澄清',()=>{
  assert.match(validateTaskAnswer('只给表格',order,'').answer,/^\| 项目/u)
  assert.equal(validateTaskAnswer('不要明细也不要合计',order,'').verified,false)
})

test('筛选后的查重与复核只使用指定行，表内序号按当前显示顺序计算',()=>{
  const filtered='筛选数量大于20盒后只查筛选结果的重复项，生成表格'
  assert.deepEqual(runTaskTool('find_duplicates',repeated,filtered),{duplicates:[]})
  assert.doesNotMatch(validateTaskAnswer(filtered,repeated,'').answer,/甲|17盒/u)
  const two={rows:[a,b,a,b]}
  const checked=validateTaskAnswer(filtered,two,'').answer
  assert.match(checked,/筛选结果重复项为乙（盒） 第1、2行/u)
  assert.doesNotMatch(checked,/甲/u)
  assert.match(validateTaskAnswer('数量大于20盒，核对原始清单重复项',two,'').answer,/原始清单重复项为甲（盒） 第1、3行/u)
  assert.deepEqual(runTaskTool('find_duplicates',two,'按数量降序取前2条，查重'),{
    duplicates:[{label:'乙',unit:'盒',positions:[1,2],quantities:['29','29']}],
  })
})
test('未支持分页时禁止自动放大到整份清单',()=>{
  for(const text of ['按数量降序生成表格每页2行只返回第2页','查重并给我第二页','生成分页表格']) {
    const check=validateTaskAnswer(text,repeated,'')
    assert.equal(check.verified,false)
    assert.match(check.answer,/不支持分页/u)
    assert.deepEqual(runTaskTool('aggregate_data',repeated,text),{clarify:check.answer})
  }
})

test('否定、跨分句或不明确的原始清单描述不会扩大查重和复核范围',()=>{
  for(const phrase of ['筛选结果查重，不查原始清单','仅查筛选结果的重复项，不要对原始清单查重',
    '对筛选结果查重，不要检查全部行','忽略原始清单，查重','核对原始清单的说明，重复项']) {
    const text='多智能体协作：数量大于20盒，'+phrase
    assert.deepEqual(runTaskTool('find_duplicates',repeated,text),{duplicates:[]})
    assert.doesNotMatch(validateTaskAnswer(text,repeated,'').answer,/甲|17盒/u)
  }
})
