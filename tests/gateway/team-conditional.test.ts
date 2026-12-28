import assert from 'node:assert/strict'
import test from 'node:test'
import { renderStructured,structuredPlan } from '../../apps/gateway/team-structured.ts'
import { composition } from '../../apps/gateway/team-composition.ts'
import { conditionalSchedule } from '../../apps/gateway/team-conditional.ts'
import { briefConstraints, briefViolations } from '../../apps/gateway/team-constraints.ts'
import { scheduleIssues } from '../../apps/gateway/team-schedule.ts'

const unknown='两间教室等容但座位数待定，读者人数是单间容量的两倍，两间必须错时使用，每间各有一位志愿者值守。主持人只能到场半天，每场时长和换场时间待定。请说明能否全部参加和成立条件。'
const lecture='三间会议室容量相同，单间座位数未知，报名人数为每间会议室座位数的三倍，各室须错时使用。主持人可用时长未知，换场时长未定，每场用时待定。请说明可行条件。'

test('等容错时场地仅给条件，保留专名处理边界及逐室值守，不猜半天的时刻或时长',()=>{
  const q='为海风书屋制定一份讲座实施计划，写出海风书屋全名。'+unknown
  const facts=conditionalSchedule(q)
  assert.ok(facts)
  assert.ok(!facts.includes('海风书屋'))
  assert.match(facts,/2N.*2批.*每批N人.*每人只参加一场/u)
  assert.match(facts,/错时.*每室.*志愿者.*值守/u)
  assert.match(facts,/每场.*T.*换场.*G.*主持人.*半天.*H/u)
  assert.match(facts,/2T\s*\+\s*G\s*≤\s*H/u)
  assert.match(facts,/尚不能确定|暂不能确定|目前无法确定/u)
  assert.doesNotMatch(facts,/\d[:：点]|\d+(?:分钟|小时|座)|全员可参加|全部都能参加|方案可行/u)
  assert.deepEqual(briefViolations(briefConstraints(q),'海风书屋。'+facts),[])
  assert.deepEqual(scheduleIssues(q,facts),[])
})

test('场数由整倍关系确定，扣除末场后的空隙，不强加志愿者、时长或半天',()=>{
  const facts=conditionalSchedule(lecture)
  assert.ok(facts)
  assert.match(facts,/3N.*3批.*每批N人/u)
  assert.match(facts,/3T\s*\+\s*2G\s*≤\s*H/u)
  assert.doesNotMatch(facts,/志愿者|值守|半天/u)
  const alternate=lecture.replace('三倍','４倍').replace('各室须错时使用','各室不得同时使用，每室需专人值守')
  assert.match(conditionalSchedule(alternate)??'',/专人值守.*4T\s*\+\s*3G\s*≤\s*H/su)
  assert.equal(conditionalSchedule(unknown.replace('两倍','２倍')),conditionalSchedule(unknown))
  assert.equal(conditionalSchedule(unknown.replace('两间必须','2间教室必须')),conditionalSchedule(unknown))
  assert.equal(conditionalSchedule(unknown.replace('两间必须','2间会议室必须')),undefined)
  assert.equal(conditionalSchedule(unknown.replace('两间必须','3间教室必须')),undefined)
})

test('等容、倍数、未知量、错时和可用时段缺一不可，不从半天补数字',()=>{
  for(const [from,to] of [
    ['等容但',''],['等容','不等容'],['座位数待定','座位数为25个'],['座位数待定','每间容量不同'],
    ['两间教室','多间教室'],['单间容量','总容量'],['单间容量','场地容量'],['两倍','若干倍'],
    ['两倍','两倍多'],['两倍','约两倍'],['两倍','2.5倍'],['两倍','一倍'],['两倍','零倍'],
    ['必须错时','无需错时'],['两间必须错时使用',''],['两间必须错时','三间必须错时'],
    ['每场时长和',''],['换场时间待定','换场时间至少五分钟'],['每场时长和换场时间待定','每场六十分钟'],
    ['主持人只能到场半天','主持人只在上午九点到十二点出席'],['主持人只能到场半天',''],
  ]) assert.equal(conditionalSchedule(unknown.replace(from,to)),undefined,from+'→'+to)
})

test('附带约束整体退回原路径，不抛弃占座、跨日、混合任务或额外值守要求',()=>{
  for(const extra of ['不得分批','须同时参加','每位读者都要参加每场','每人参加两场','必须在同一间上课',
    '跨日举行','次日才能开第二场','主持人需要占座','主持人每场占一个座位','给嘉宾预留座位',
    '志愿者轮换值守','只有一名志愿者','活动还要留出午休时间','每场另需签到和清场','限开一场',
    '另有十位临时听众','另请列出预算','请给出预算方案','请制定跨日排班','请给出具体排班','给出场地费用计划','只输出表格','务必给出准确钟点','每场时长不同',
    '报名人数是单间容量的三倍','每间教室座位数未定','请再安排一次答疑'])
    assert.equal(conditionalSchedule(unknown+extra+'。'),undefined,extra)
  assert.equal(conditionalSchedule('请解释“'+unknown+'”'),undefined)
  assert.equal(conditionalSchedule(''),undefined)
})

test('不同活动用语和拆分条款采用相同条件，不补充值守身份或引入固定时刻',()=>{
  const separate='有两个等容的教室，单间容量尚未确定，参加人数为单间容量的三倍，每间必须错时使用。'+
    '主持人仅能出席半天，单场时长与转场间隔均待定。每人仅参加一场。能否全员参加？'
  const facts=conditionalSchedule(separate)
  assert.ok(facts)
  assert.match(facts,/3T \+ 2G ≤ H/u)
  assert.doesNotMatch(facts,/志愿者|值守|\d点/u)
  for(const q of [separate.replace('单间容量尚未确定','座位数为四十'),separate.replace('三倍','三到四倍'),
    separate.replace('错时','不必错时'),separate.replace('仅能出席半天','可以出席两个半天'),
    separate.replace('单场时长与转场间隔均待定','单场时长与转场间隔合计待定')])
    assert.equal(conditionalSchedule(q),undefined,q)
})

test('条件结论纳入复核且不伪造时刻，导语不能私自改成肯定结论',()=>{
  const q='为海风书屋制定一份讲座实施计划，写出海风书屋全名。'+unknown
  const plan=structuredPlan(q)
  assert.equal(plan?.kind,'conditional')
  assert.equal(plan?.feasible,undefined)
  const body='提前登记，核实到场人员和座位，再通知分组。'
  const {material}=composition(q,body)
  assert.ok('facts' in material && material.facts===plan?.block)
  const answer=renderStructured(q,body)
  assert.ok(answer && answer.includes('海风书屋') && answer.includes('2T + G ≤ H'))
  assert.doesNotMatch(answer,/00:00/u)
  for(const claim of ['可保证全员参加。','全员必然可行。','上午集合。','预计在00:00开始。','分两场，每场三十人。'])
    assert.equal(renderStructured(q,claim),undefined,claim)
})
