import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints, briefViolations, constraintIndex } from '../../apps/gateway/team-constraints.ts'

const question='为林间书社制定一份读书会实施计划，写明林间书社全名。已报名的读者是场地座位数的两倍，只有两名志愿者，两间教室必须错时使用且都需专人值守，读者须全部参加，主持人只能到场半天。请给出具体排班并核对各项约束能否同时满足，说明取舍。'
const check=(prompt:string,answer:string)=>briefViolations(briefConstraints(prompt),answer)

test('本轮原话按顺序冻结，不改数字、时间、引号中的分隔符或否定词',()=>{
  const text='请保留“早上 8:30，预算 1,000.50 元；不要打折”。场地只有 1.5 小时，场地只有 1.5 小时；不可加时！'
  const result=briefConstraints(text)
  assert.deepEqual(result,{version:1,names:[],clauses:['请保留“早上 8:30，预算 1,000.50 元；不要打折”','场地只有 1.5 小时','不可加时']})
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result)
  for(const part of [result,result.clauses,result.names]) assert.ok(Object.isFrozen(part))
  assert.deepEqual(briefConstraints(text),result)
  const dense=Array.from({length:50},(_,i)=>'保留第'+i+'项').join('。')+'。写出长河书屋全名'
  const {clauses,names}=briefConstraints(dense)
  assert.ok(clauses.length<=20 && clauses.every(item=>dense.includes(item)))
  for(const item of dense.split('。')) assert.ok(clauses.some(part=>part.includes(item)))
  assert.deepEqual(names,['长河书屋'])
  assert.throws(()=>briefConstraints('合'.repeat(4001)),RangeError)
})

test('只提取明确要求保留的专名，支持并列、引号和重复，互不继承',()=>{
  for(const [prompt,name] of [
    ['为青松书社策划一场读书分享会，分为方案和风险应对两节，写出青松书社全名。','青松书社'],
    ['星河书屋想举办读书分享会，场地紧张且志愿者有限，请制定一份实施计划，说明怎样安排更稳妥，写出星河书屋全名。','星河书屋'],
    [question,'林间书社'],
  ]) assert.deepEqual(briefConstraints(prompt).names,[name])
  const prompt='请写明松风书局和青松书社的全称，保留名称“Blue, River”，写出松风书局全名。'
  assert.deepEqual(briefConstraints(prompt).names,['松风书局','青松书社','Blue, River'])
  assert.deepEqual(check(prompt,'松风书局与青松书社'),['missing_name'])
  assert.deepEqual(check(prompt,'松风书局、青松书社、Blue, River'),[])
  assert.deepEqual(briefConstraints('写出“山与海”与青松书社的全名，品牌名称必须是河岸书屋。').names,['山与海','青松书社','河岸书屋'])
  assert.deepEqual(briefConstraints('写出和风书社与山与海书屋全名').names,['和风书社','山与海书屋'])
  for(const text of ['为青松书社写活动方案','不用写明青松书社全名','不要写出松风书局的全名','请写出主办方全称','请保留原有格式','请不要保留名称“原名”'])
    assert.deepEqual(briefConstraints(text).names,[],text)
})

test('机构全名不允许自行扩写，待核实标签不改变事实来源，问题码不含原文',()=>{
  assert.deepEqual(check(question,'林间书社读书会实施计划（面向林间书社阅读与文化发展中心）'),['invented_name'])
  for(const answer of ['林间书社文化传播有限公司（暂定，待核实）','主办方全称：上海市林间书社（需确认）','林间书社（全称暂定为林间书社文化交流中心）','林间书社文化创意有限公司（拟）'])
    assert.deepEqual(check(question,answer),['invented_name'],answer)
  assert.deepEqual(check(question,'林间书社读书会。林间书社与文化中心分别派人。'),[])
  assert.deepEqual(check('写出林间书社全名。登记名称为林间书社文化传播有限公司。','林间书社文化传播有限公司'),[])
  assert.deepEqual(check('写明“专属标记-17”全称，写出“专属标记-18”全名','另一段敏感文字'),['missing_name'])
})

test('Markdown 强调不能隔断原名与扩写部分，格式本身不构成扩写',()=>{
  for(const text of ['林间书社先后举办两场。**林间书社**文化发展有限公司。','__林间书社__阅读与文化发展中心。','林间书社**文化传播有限公司**（待核）'])
    assert.deepEqual(check(question,text),['invented_name'],text)
  assert.deepEqual(check(question,'**林间书社**与文化中心分别派人。'),[])
  assert.deepEqual(check('写出林间书社全名。登记名称为林间书社文化发展有限公司。','**林间书社**文化发展有限公司。'),[])
})

test('后置假设不掩盖主方案冲突，同时保留对被否决做法的解释',()=>{
  assert.deepEqual(check(question,'林间书社主方案：两间教室可同时使用，如不可行则启用错时备选。'),['condition_conflict'])
  assert.deepEqual(check(question,'林间书社首选安排三名志愿者，若不符合要求可再减员。'),['quantity_conflict'])
  for(const text of ['严禁两间教室同时使用，务必错开。','两间教室同时使用，这违反错时要求。','安排三名志愿者，显然不可行。',
    '两室同时开放不符合规定。','如获准取消错时，可让两间教室同时使用。'])
    assert.deepEqual(check(question,'林间书社。'+text),[],text)
  assert.deepEqual(check('两间教室不要求严格错时使用。','两间教室同时使用。'),[])
  assert.deepEqual(check('不禁止增派志愿者。','建议增派志愿者。'),[])
})

test('原有硬性条件不能改成备选，数量按同类资源比较',()=>{
  assert.deepEqual(check(question,'林间书社。严格错时方案：两间教室同时使用'),['condition_conflict'])
  assert.deepEqual(check(question,'林间书社。禁止两间教室同时使用'),[])
  for(const answer of ['主方案：两间教室同时使用。备选：改为错时。','先允许两室并行开放，再讨论错时。','主持人全天到场。',
    '主方案：同时启用两间教室，若必须错时再调整。','主方案假设允许两间教室同时开放。'])
    assert.deepEqual(check(question,'林间书社。'+answer),['condition_conflict'],answer)
  for(const answer of ['安排 3 名志愿者上岗。','三位志愿者分别负责签到和两个教室。','志愿者共四人。'])
    assert.deepEqual(check(question,'林间书社。'+answer),['quantity_conflict'],answer)
  assert.deepEqual(check('预算不得超过500元','总预算600元'),['quantity_conflict'])
  assert.deepEqual(check('预算最多 1,000.50 元','预算 1,000.51 元'),['quantity_conflict'])
  assert.deepEqual(check('至少3名工作人员','工作人员仅2名'),['quantity_conflict'])
  assert.deepEqual(check('两间教室不得同时开放','两间教室同时开放'),['condition_conflict'])
  assert.deepEqual(check('不得增派志愿者','建议增派一名志愿者'),['condition_conflict'])
})

test('只检查明确矛盾，区分否定、条件假设和无关资源',()=>{
  for(const answer of [
    '林间书社。两间教室不得同时使用，2 位志愿者各守一间。主持人仅到场半天，容量与换场时间待核。',
    '林间书社。两室同时开放违反错时要求，不能采用。原条件下分两场，每场一名志愿者值守。',
    '林间书社。若取消错时要求，可让两间教室同时使用。如果增派3名志愿者，可另作安排。',
    '林间书社。不能安排三名志愿者，也不安排主持人全天到场。安排 3 名读者协助引导。',
    '林间书社。两间教室同时消毒，两位志愿者分别值守，开课时间严格错开。',
  ]) assert.deepEqual(check(question,answer),[],answer)
  assert.deepEqual(check('不必错时使用，也不限制人手','两室同时开放。安排三名志愿者'),[])
  assert.deepEqual(check('两间教室不需要错时','两间教室同时使用'),[])
  assert.deepEqual(check('志愿者不能同时离开','两间教室同时开放'),[])
  assert.deepEqual(check('预算不得超过500元','预算400元，原价600元'),[])
  assert.deepEqual(check('最多三位讲师','安排2名讲师'),[])
})

test('明确禁止的表格、代码块和字面内容按实际输出检查',()=>{
  const table='|时间|人员|\n|---|---|\n|8:30|甲|'
  assert.deepEqual(check('不要使用表格',table),['forbidden_format'])
  assert.deepEqual(check('不使用表格',table),['forbidden_format'])
  assert.deepEqual(check('禁止代码块','```sh\ntrue\n```'),['forbidden_format'])
  assert.deepEqual(check('不得出现“合成标记”','合成标记'),['forbidden_format'])
  assert.deepEqual(check('不要使用表格','不用表格。甲 | 乙，轮流值守。'),[])
  assert.deepEqual(check('不禁止表格',table),[])
})

test('断点只登记专名和要求的原文位置，换原话不可沿用',()=>{
  const text='📖 为林间书社举办读书会，写明林间书社全名，必须错时。'
  const rules=briefConstraints(text)
  const index=constraintIndex(text,rules)
  for(const key of ['names','clauses'] as const)
    assert.deepEqual(index[key].map(pair=>text.slice(...pair)),rules[key])
  assert.doesNotMatch(JSON.stringify(index),/林间|错时/u)
  assert.throws(()=>constraintIndex('别的要求',rules),/定位/u)
})
