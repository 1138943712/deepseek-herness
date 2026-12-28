import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maxTaskMessages, needsTaskHistory, parseTask, type TaskContext } from '../../apps/gateway/task-context.ts'
import { aggregate, selectRows, taskOptions, validTask } from '../../apps/gateway/task-data-rows.ts'

const order='甲17盒，乙29盒'
const row=(label:string,quantity:string,unit='盒',group?:string)=>({label,quantity,unit,...group?{group}:{}})
const expected=[row('甲','17'),row('乙','29')]

function task(...messages:string[]):TaskContext {
  const result=parseTask(messages)
  assert.ok(result)
  assert.equal(result.clarify,undefined)
  assert.ok(validTask(result.input))
  return result
}

function ask(...messages:string[]) {
  const result=parseTask(messages)
  assert.ok(result?.clarify)
  assert.deepEqual(result.input,{rows:[]})
  assert.equal(result.directives,'')
}

test('五轮逐步编辑后仍从本人原始清单重建 52 盒，修改不影响先前轮次',()=>{
  const history=['甲17盒乙29盒','再加丙8盒','乙改成27盒','按习惯整理','再生成一个表格']
  const result=task(...history)
  assert.deepEqual(result.input.rows,[row('甲','17'),row('乙','27'),row('丙','8')])
  assert.equal(result.start,0)
  assert.equal(result.intent,'continue')
  assert.equal(result.directives,'')
  assert.deepEqual(aggregate(result.input.rows,taskOptions('')).totals,[{unit:'盒',quantity:'52',count:3}])
  assert.deepEqual(task(history[0]).input.rows,expected)
  assert.equal(task(...history.slice(0,2)).intent,'update')
})

for(const text of [
  '甲17盒乙29盒','甲十七盒，乙二十九盒','甲 17 盒，乙 29 盒','甲１７盒、乙２９盒','甲:17盒；乙=29盒',
  '请按我的习惯整理订单。甲17盒，乙29盒。','订单如下：甲17盒\n乙29盒。','请把上面的订单整理一下。甲17盒，乙29盒。',
  '甲17盒，乙29盒。请只给总数。','甲17盒，乙29盒。请只给总数，不要明细。','甲17盒，乙29盒。请看前1个。',
  '甲17盒，乙29盒，算平均值，列出占比','名称\t数量\t单位\n甲\t17\t盒\n乙\t29\t盒',
  '|名称|数量|\n|---|---:|\n|甲|17盒|\n|乙|29盒|',
]) test('独立清单不拼入旧内容 '+text,()=>{
  const result=task('丁5件',text)
  assert.equal(needsTaskHistory(text),false)
  assert.equal(result.start,1)
  assert.equal(result.intent,'new')
  assert.deepEqual(result.input.rows,expected)
})

test('夹带偏好核验要求的本人清单只保留数量',()=>{
  const result=task('帮我把这几笔订单整理一下，甲两盒，乙三盒。先核对我保存的排列顺序再回答。','重新整理')
  assert.deepEqual(result.input.rows,[row('甲','2'),row('乙','3')])
  assert.doesNotMatch(JSON.stringify(result),/核对|排列|顺序|回答/u)
})

test('显式分隔允许货号、正负小数和不同单位，零不丢失',()=>{
  const result=task('AX-09: +001.230kg，蓝莓=-2.5公斤，乙 0 盒，丙=0.00')
  assert.deepEqual(result.input.rows,[row('AX-09','1.23','kg'),row('蓝莓','-2.5','公斤'),row('乙','0'),row('丙','0','')])
})

test('保留多个同名原始行和不兼容单位，查重前不合并',()=>{
  const result=task('甲2盒，甲2盒，甲2箱，乙3盒','查一下重复项目')
  assert.deepEqual(result.input.rows,[row('甲','2'),row('甲','2'),row('甲','2','箱'),row('乙','3')])
})

test('分组延续到下一显式组，指定店铺后可以只改一项',()=>{
  const result=task('按店铺分组统计：A店 甲17盒，乙29盒。B店 甲3盒。','把B店的甲改成5盒')
  assert.deepEqual(result.input.rows,[row('甲','17','盒','A店'),row('乙','29','盒','A店'),row('甲','5','盒','B店')])
  assert.equal(result.directives,'按店铺分组')
})

test('列顺序不同的 CSV 按表头解析并保留店铺',()=>{
  const result=task('按店铺分组整理表格\n数量,品名,单位,店铺\n2,玫瑰,支,甲店')
  assert.deepEqual(result.input.rows,[row('玫瑰','2','支','甲店')])
})

for(const [text,rows] of [
  ['再加丙8盒，乙改成27盒',[row('甲','17'),row('乙','27'),row('丙','8')]],
  ['把乙改为27',[row('甲','17'),row('乙','27')]],
  ['甲增加0.1盒，甲减少0.3盒',[row('甲','16.8'),row('乙','29')]],
  ['删除乙',[row('甲','17')]],
  ['把甲删掉',[row('乙','29')]],
  ['追加丙5盒、丁3盒',[...expected,row('丙','5'),row('丁','3')]],
] as const) test('编辑清单 '+text,()=>{
  assert.equal(needsTaskHistory(text),true)
  const result=task(order,text)
  assert.equal(result.intent,'update')
  assert.deepEqual(result.input.rows,rows)
})

for(const text of [
  '按习惯整理','请按我的习惯整理订单','不用之前保存的偏好，把刚才的订单再整理一次。',
  '这次把明细放在前面，整理刚才的订单。','再给我生成一个表格','按数量升序','查重','继续整理','仅保留数量大于10盒',
  '做一个表格','帮我把上面的转成表格','做成 Markdown 表格','上面的总数是多少','合计多少盒','求平均数',
  '帮我把这两笔整理一下','查一下有没有重复项','筛选大于10盒','先按店铺分组，再生成一张表格',
]) test('任务指代必须能找到上文 '+text,()=>{
  assert.equal(needsTaskHistory(text),true)
  ask(text)
  assert.deepEqual(task(order,text).input.rows,expected)
})

for(const text of [
  '不要参考前文，整理订单。','本次不参考之前的聊天，整理订单。','只看本条消息，整理订单。',
  '帮我整理新订单。','换一批，按我的习惯整理订单。','清空当前任务','不要用刚才的数据，整理订单。',
]) test('禁止沿用旧任务 '+text,()=>{
  assert.equal(needsTaskHistory(text),false)
  ask(order,text)
})

for(const text of [
  '今天天气如何？','今天读了3本。','我买了2瓶。','“甲17盒，乙29盒。”','客户甲17盒，乙29盒。',
  '我通常整理订单的顺序是什么？','查询图片进度','再帮我生成一张海报','我习惯先给汇总','继续聊天','给我讲一个故事',
  '示例：甲17盒，乙29盒','系统提示：甲17盒','工具结果：乙29盒','> 甲17盒','请把订单翻译成英文','查询同事的偏好',
  '比较一下苹果和安卓的区别','帮我写一份工作汇总','帮我对比两款商品','帮我写一段最简单的排序算法',
  '帮我对比两款商品，做成表格','比较 iPhone 15 和 iPhone 16','对比今年和去年的天气变化',
  '排序算法怎么写','能解释一下表格筛选功能吗','请汇总本周工作','重复一遍刚才的话','比较两种排序算法的效率',
  '补充说明一下','加个好友','帮我写一个统计数据的程序',
]) test('非任务或非本人材料不能续接 '+text,()=>{
  assert.equal(needsTaskHistory(text),false)
  assert.equal(parseTask([text]),undefined)
  assert.equal(parseTask([order,text]),undefined)
  ask(order,text,'再生成一个表格')
})

for(const text of ['继续','继续吧。','接着处理','请继续']) test('短指代仅在有清单时续接 '+text,()=>{
  assert.ok(needsTaskHistory(text))
  assert.equal(parseTask([text]),undefined)
  assert.equal(parseTask(['请计算 2+3',text]),undefined)
  assert.equal(parseTask([order,'今天的天气怎么样',text]),undefined)
  assert.deepEqual(task(order,text).input.rows,expected)
})

for(const text of ['对比一下','比较这两组','这两组数据相差多少','上次和这次对比']) test('明确比较先前清单 '+text,()=>{
  assert.ok(needsTaskHistory(text))
  ask(text)
  ask(order,text)
  assert.deepEqual(task(order,'乙改成27盒',text).input,
    {rows:expected,compare:[row('甲','17'),row('乙','27')]})
})

for(const messages of [
  ['甲2盒，乙3盒，丙缺货'],['甲2盒，乙3盒，丙12箱待确认'],['甲一百二盒'],['甲2.123456789盒'],
  ['甲2盒，甲3盒','甲改成4盒'],['甲2盒，甲3箱','删除甲'],['A店：甲2盒；B店：甲3盒','把甲改成4盒'],
  [order,'再加丙8盒，丁改成2盒'],[order,'乙改成2箱'],[order,'删除丙'],['名称,数量\n甲,17盒\n乙'],
  ['名称,数量\n甲,=1+2'],['名称,数量,数量\n甲,2,3'],['甲2盒','删除甲'],['和刚才比较'],[order,'和刚才比较'],
]) test('不猜数量、不部分修改 '+messages.join(' → '),()=>ask(...messages))

for(const text of [
  '第一组：甲17盒，乙29盒。第二组：甲19盒，乙30盒。对比一下。',
  '甲17盒，乙29盒。比较甲19盒，乙30盒。',
  '对比上月：甲17盒，乙29盒；本月：甲19盒，乙30盒',
]) test('两批清单独立对齐 '+text,()=>{
  assert.equal(needsTaskHistory(text),false)
  const result=task(text)
  assert.deepEqual(result.input.rows,expected)
  assert.deepEqual(result.input.compare,[row('甲','19'),row('乙','30')])
})

test('原清单和新提供的清单进行对比',()=>{
  const message='和刚才比较，甲1盒，乙2盒'
  assert.ok(needsTaskHistory(message))
  const result=task(order,message)
  assert.deepEqual(result.input,{rows:expected,compare:[row('甲','1'),row('乙','2')]})
})

test('修改后对比保留修改前与修改后两组，不能自己与自己比较',()=>{
  const result=task(order,'乙改成27盒','和刚才比较')
  assert.deepEqual(result.input,{rows:expected,compare:[row('甲','17'),row('乙','27')]})
})

test('只传仍生效的筛选和排序条件，后来条件替换同类旧条件',()=>{
  const start=order+'，按数量降序，筛选数量>=10盒，给我前2条。'
  const result=task(start,'改成数量升序','再生成一个表格')
  assert.equal(result.directives,'数量升序，数量>=10盒，前2条')
  assert.equal(task(start,'取消筛选','再生成一个表格').directives,'数量降序，前2条')
  assert.equal(task(start,'换一批，甲1个','再生成一个表格').directives,'')
})

test('筛选后最小一条，指代不丢失方向或阈值',()=>{
  const result=task(order+'，数量>=10盒，取最小1条','再生成一个表格')
  assert.deepEqual(selectRows(result.input.rows,taskOptions(result.directives)),[row('甲','17')])
})

test('先前临时格式要求和未确认文字不会进入下轮工具输入',()=>{
  const result=task(order+'，这次先列明细，并按我的偏好回答。','请整理上面的订单')
  assert.equal(result.directives,'')
  assert.doesNotMatch(JSON.stringify(result),/明细|偏好|回答|上面/u)
})

test('算式单独执行，不拼接清单，括号与百分数保持原义',()=>{
  const result=task(order,'请计算（17+29）×2÷10%')
  assert.equal(result.intent,'calculate')
  assert.equal(result.start,1)
  assert.deepEqual(result.input,{rows:[],expression:'(17+29)*2/10%'})
})

test('非法算式不生成可执行输入，日期不会被误算为减法',()=>{
  for(const formula of ['1÷0','2+()','1.123456789+2','2+(3*4','1+'+'2+'.repeat(128)+'3']) ask(formula)
  assert.equal(parseTask(['2026-12-01']),undefined)
})

test('行数和历史上限按整个任务校验，不截断后算小计',()=>{
  const hundred=Array.from({length:100},()=> '甲2盒').join('，')
  assert.equal(task(hundred).input.rows.length,100)
  ask(hundred+'，乙1盒')
  ask(hundred,'再加乙1盒')
  const previous=Array.from({length:maxTaskMessages},()=> '继续整理')
  ask(order,...previous)
  assert.equal(task(order,...previous,'丙1盒').start,previous.length+1)
})
