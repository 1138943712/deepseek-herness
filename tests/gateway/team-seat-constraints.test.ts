import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { scheduleExample } from '../../apps/gateway/team-example.ts'
import { finalizeBrief } from '../../apps/gateway/team-numbers.ts'
import { normalize, requirements, scheduleIssues } from '../../apps/gateway/team-schedule.ts'
import { renderStructured, structuredPlan } from '../../apps/gateway/team-structured.ts'

const base='为青禾书社制定读书会实施计划。共60名读者参加，每间教室有30个座位，两间教室必须错时使用。主持人上午9点到12点，每场70分钟，换场至少20分钟。请给出具体排班并说明是否可行。'
const split='第1场09:00–10:10，30人。第2场10:30–11:40，30人。全员可参加，方案可行。'
const hold='每场预留一个座位给主持人。'

test('物理容量扣除主持人席位再向上取整，不能把主持人当成报名读者或减少报名人数',()=>{
  for(const condition of [hold,'每间为主持人留一席。','每场有一座留给主持人。','主持人须占一席。',
    '主持人每场占用１个座位。','每场需要扣除主持人的一个座位。','每场有1个座位供主持人使用。']) {
    const q=base+condition
    const p=structuredPlan(q)
    const s=p?.schedule
    assert.ok(s,condition)
    assert.deepEqual([s.total,s.seats,s.reserved,s.rounds,s.required,s.available],[60,29,1,3,250,180])
    assert.equal(s.feasible,false)
    assert.deepEqual(s.slots,[])
    assert.match(renderStructured(q,'到场后核对报名名单。')??'',/30座.*主持人占1座.*至多29人.*至少需3场.*总用时250分钟.*可用180分钟.*差70分钟.*不可行/u)
    assert.deepEqual(scheduleExample(q),{})
    assert.ok(scheduleIssues(q,split).includes('seat_capacity'))
    assert.ok(scheduleIssues(q,'条件不可行。'+split).includes('schedule_impossible'))
    assert.deepEqual(scheduleIssues(q,'原条件下无法同时满足。若延长时段可再核算。'),[])
  }
  const ratio=base.replace('共60名读者参加','已报名读者数是单间教室座位数的两倍')+hold
  const r=requirements(normalize(ratio))
  assert.deepEqual([r.physical,r.total,r.seats,r.needed],[30,60,29,3])
})

test('原时段延长后按剩余容量分配，指定场数或剩余容量为零均不得超额',()=>{
  const q=base.replace('上午9点到12点','08:00至12:10')+hold
  const plan=structuredPlan(q)
  assert.equal(plan?.feasible,true)
  assert.deepEqual(plan?.schedule?.slots.map(s=>[s.people,s.end]),[[29,550],[29,640],[2,730]])
  assert.deepEqual(scheduleIssues(q,renderStructured(q,'')??''),[])
  assert.ok(scheduleIssues(q,split).includes('seat_capacity'))
  assert.match(renderStructured(q+'必须分两场。','')??'',/限定2场最多容纳58人，缺2个名额/u)
  const none=base.replace('30个座位','1个座位')+hold
  assert.equal(structuredPlan(none),undefined)
  assert.ok(scheduleIssues(none,'完全可行。').includes('schedule_impossible'))
})

test('不占用、独立座位、无须跨场、主持人跨场均不扣读者名额',()=>{
  for(const condition of ['主持人站立，不占座。','主持人不需要占用一个座位。','主持人座位另设。',
    '每人只参加一场，主持人须参加两场。','读者不用参加两场。','每场读者依次入座。','每间教室另设主持人座位。',
    '每间座位数已经扣除主持人占用的一席。','每位主持人都要参加两场。']) {
    const q=base+condition
    const s=structuredPlan(q)?.schedule
    assert.equal(s?.seats,30,condition)
    assert.equal(s?.feasible,true,condition)
    assert.deepEqual(scheduleIssues(q,split),[],condition)
  }
})

test('席位数、适用场次或归属不明时停止试排，普通核算也不能放行臆测结论',()=>{
  for(const condition of ['主持人占座数量待定。','每场预留若干座位给主持人。','主持人与志愿者各占一个座位。',
    '主持人第一场占一座。','主持人须占一席，主持人不占座。','每场预留两个座位。']) {
    const q=base+condition
    assert.equal(structuredPlan(q),undefined,condition)
    assert.deepEqual(scheduleExample(q),{})
    for(const answer of [split,'完全可行。','每场安排30人。','第一场30人，第二场30人。'])
      assert.equal(finalizeBrief(q,briefConstraints(q),answer).reason,'schedule',condition+answer)
    assert.deepEqual(scheduleIssues(q,'请先确认主持人实际需要预留的座位数，才能核对能否排完。'),[])
  }
})

test('所有读者多次出席不等于每人一次，普通答复也不可放行单次分配',()=>{
  for(const condition of ['所有读者均须参加两场，不得只听一场。','两场活动全体读者都要出席。',
    '每位读者都要听两场。','每名读者必须参加2轮。','全体读者必须参加每场。','所有读者都要参会两次。',
    '所有报名者须参加两场。','所有读者必须参加两场且不得缺席。','每人参加第一场和第二场。']) {
    const q=base+condition
    assert.equal(structuredPlan(q),undefined,condition)
    assert.deepEqual(scheduleExample(q),{})
    for(const answer of [split,'按每人只参加一场排班。','可以全部参加。','两场各30人。'])
      assert.ok(scheduleIssues(q,answer).includes('attendance_conflict'),condition+answer)
    assert.deepEqual(scheduleIssues(q,'按原条件无法同时满足。每位读者都要听完两场，不能按每人一次排班。'),[])
  }
})
