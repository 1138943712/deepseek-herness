import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize, requirements, scheduleIssues } from '../../apps/gateway/team-schedule.ts'

const plan='为书社制定一份读书会实施计划。已报名的读者是单间教室座位数的两倍，每间教室有40个座位，只有两名志愿者，两间教室必须错时使用且都需专人值守，读者须全部参加，主持人只能到场半天（上午9点到12点），每场75分钟，换场至少15分钟。请给出具体排班并核对各项约束能否同时满足，说明取舍。'
const seats='请给出具体排班。80人参加，分两场，每场最多40人，必须错时，时间为09:00至12:00，每场75分钟，换场至少15分钟。'
const good='第一场09:00–10:15，40人。第二场10:30–11:45，40人。'
const workshop='请给出具体排班。70名读者全部参加，分两批，每间教室35个座位，两间教室必须错时，主持人09:00至12:00，每场70分钟，换场至少20分钟。'
const arrangement='第一场09:00—10:10，A教室，35人，志愿者甲值守；第二场10:30—11:40，B教室，35人，志愿者乙值守。'
const table='| 时间 | 场次 | 人数 |\n|---|---|---|\n|09:00–10:15|第一场|40|\n|10:15—10:30|换场|—|\n|10:30–11:45|第二场|40|'

test('排班按原话验证错时、容量、窗口与换场，支持 4.5 真实答案的内联、中文和表格写法',()=>{
  const inline='读者人数：每间教室40座，共80人，分两批各40人。第一场9:00—10:15，在40座的教室A举行，80人中第一批40人参加；10:15—10:30换场15分钟，第一批离场、第二批入场；第二场10:30—11:45，在40座的教室B举行，第二批40人参加。主持人到场时段为上午9:00—12:00，全程可主持两场。'
  for(const q of [plan,seats]) for(const a of [good,inline,table,
    '两批各四十人。第一场：上午九点至十点十五分，第二场十点半至十一点四十五分。',
    '**主持人 09:00-12:00**\n- 甲室 09:00~10:15 40人\n- 换场 10:15~10:30\n- 乙室 10:30~11:45 40人',
    '每场40人。第一场09:15–10:30，第二场10:45–12:00。若并行会违反要求。'])
    assert.deepEqual(scheduleIssues(q,a),[],a)
})

test('差一个座位、少一位读者和自报合计均不能通过，分场人数可以不均等',()=>{
  for(const q of [seats,plan]) {
    assert.deepEqual(scheduleIssues(q,good.replace('40人','41人').replace('45，40人','45，39人')),['seat_capacity'])
    assert.deepEqual(scheduleIssues(q,good.replace('40人','39人')+'共80人。'),['attendance'])
    assert.deepEqual(scheduleIssues(q,good+'合计79人。'),['attendance'])
    assert.ok(scheduleIssues(q,table.replace('40','41')).includes('seat_capacity'))
    assert.ok(scheduleIssues(q,'每场41人。'+good.replaceAll('40人','')).includes('seat_capacity'))
  }
  assert.deepEqual(scheduleIssues(seats.replace('80人','75人'),good.replace('40人','35人')),[])
})

test('按时间点复算，不能用文字保证、换场行或重复强调掩盖差一分钟',()=>{
  for(const q of [seats,plan]) {
    assert.ok(scheduleIssues(q,good.replace('10:30','10:14')).includes('schedule_overlap'))
    assert.ok(scheduleIssues(q,good.replace('10:30','09:00').replace('11:45','10:15')).includes('schedule_overlap'))
    assert.deepEqual(scheduleIssues(q,good.replace('10:15','10:14')+'两场均75分钟。'),['session_duration'])
    assert.deepEqual(scheduleIssues(q,table.replace('10:30–11:45','10:29–11:44')),['changeover'])
    assert.deepEqual(scheduleIssues(q,good.replace('10:30–11:45','10:46–12:01')),['time_window'])
    assert.ok(scheduleIssues(q,good.replace('09:00','08:59')).includes('time_window'))
  }
})

test('换场写出两间教室时仍按前后两场复算，保留换场后的正式时段',()=>{
  for (const transfer of ['10:15–10:30从甲室换场至乙室','转场（教室A→教室B）10:15–10:30']) {
    const answer='第一场09:00–10:15，40人。'+transfer+'。第二场10:30–11:45，40人。'
    assert.deepEqual(scheduleIssues(seats,answer),[])
    assert.deepEqual(scheduleIssues(seats,answer.replace('10:30–11:45','10:29–11:44')),['changeover'])
  }
  assert.deepEqual(scheduleIssues(seats,'甲室09:00–10:15，40人。换场后乙室10:30–11:44，40人。'),['session_duration'])
})

test('可用窗口和横跨两场的汇总不是第三场，排在分场前后均可',()=>{
  for(const summary of ['两场在09:00–12:00内完成。','09:00–12:00共180分钟。','总用时09:00–11:45。',
    '活动期间09:00–11:45。','时间安排（09:00–12:00）','09:00–11:45']) {
    const answer='每场40人。'+good
    assert.deepEqual(scheduleIssues(plan,answer+summary),[],summary)
    assert.deepEqual(scheduleIssues(plan,summary+'\n'+answer),[],summary)
  }
  assert.deepEqual(scheduleIssues(plan,'每场40人。09:00–10:15、10:30–11:45。总用时09:00–11:45。'),[])
  assert.deepEqual(scheduleIssues(plan,'时间安排（09:00–12:00）：第一场09:00–10:15，40人，第二场10:30–11:45，40人。'),[])
})

test('换场及机动时段不占场次，换场说明中第一批离场不算正式场次',()=>{
  const answer='每场40人。第一场09:00–10:15。10:15–10:30换场：第一批离场。第二场10:30–11:45。11:45–12:00机动。'
  assert.deepEqual(scheduleIssues(plan,answer),[])
  assert.deepEqual(scheduleIssues(plan,answer.replace('10:30–11:45','10:29–11:44')),['changeover'])
  assert.ok(scheduleIssues(plan,answer.replace('第二场10:30–11:45。','')).includes('schedule_missing'))
})

test('总时段不能掩盖真实错排，明确的超长第三场仍须拦截',()=>{
  const answer='每场40人。'+good
  for(const extra of ['另安排第三场09:00–12:00。','09:00–12:00：第三场。','09:00–12:00，另安排40人。','甲室09:00–12:00。']) {
    const issues=scheduleIssues(plan,answer+extra)
    assert.ok(issues.includes('session_duration') && issues.includes('schedule_overlap'),extra)
  }
  const summary='时间安排（09:00–12:00）\n'
  assert.deepEqual(scheduleIssues(plan,summary+answer.replace('10:15','10:14')),['session_duration'])
  assert.deepEqual(scheduleIssues(plan,summary+answer.replace('10:30–11:45','10:14–11:29')),['schedule_overlap'])
  assert.ok(scheduleIssues(plan,summary+'第一场09:00–10:15，40人。').includes('schedule_missing'))
})

test('总用时按实际场次首尾复算，区分可用窗口、净活动时间和额外机动时间',()=>{
  const rule=requirements(normalize(workshop))
  assert.deepEqual([rule.total,rule.seats,rule.rounds,rule.limit,rule.session?.minutes,rule.gap?.minutes],[70,35,2,180,70,20])
  for(const statement of ['总用时180分钟（含换场）。','总用时（含换场）为2小时41分钟。','总耗时：一百五十九分钟。'])
    assert.deepEqual(scheduleIssues(workshop,arrangement+statement),['total_duration'],statement)
  for(const statement of ['总用时160分钟（含换场），预留20分钟机动。','总用时为2小时40分钟。','总用时不超过180分钟。',
    '主持人可用总时长180分钟。','总用时140分钟（不含换场）。','总用时180分钟（含换场与20分钟机动）。',
    '若换场延长到40分钟，总用时180分钟。','备选方案总用时180分钟，不可采用。'])
    assert.deepEqual(scheduleIssues(workshop,arrangement+statement),[],statement)
  const later=arrangement.replace('10:30—11:40','10:40—11:50')
  assert.deepEqual(scheduleIssues(workshop,later+'总用时170分钟。'),[])
  assert.deepEqual(scheduleIssues(workshop,later+'总用时160分钟。'),['total_duration'])
})

test('已分配全员却断言无法全部参加，不能用正确的分场人数掩盖矛盾',()=>{
  for(const statement of ['70人无法全部参加。','70名读者不能全部参加。','无法全员参加。'])
    assert.deepEqual(scheduleIssues(workshop,arrangement+statement),['attendance_conflict'],statement)
  assert.deepEqual(scheduleIssues(workshop,arrangement+'总用时180分钟（含换场）。70人无法全部参加。'),
    ['total_duration','attendance_conflict'])
  for(const statement of ['70人全部参加。','70人无法全部同时参加。','70人无法全部参加同一场。','若只办一场，70人无法全部参加。',
    '假如只办一场，70人无法全部参加。',
    '只办一场不可行，70人无法全部参加。','并非70人无法全部参加。','70人无法全部参加两场，但每人都参加一场。'])
    assert.deepEqual(scheduleIssues(workshop,arrangement+statement),[],statement)
})

test('明确同场安排读者会违反错时，保留并行值守、否定句和条件式风险提示',()=>{
  const simultaneous='9:00—10:10，A教室，35人，志愿者甲值守；B教室同场安排35人，志愿者乙值守。'
  assert.ok(scheduleIssues(workshop,simultaneous).includes('schedule_overlap'))
  for(const statement of ['B教室同场安排35人，志愿者乙值守。','两间教室同时开场。','两场并行进行。','两场并行。'])
    assert.ok(scheduleIssues(workshop,arrangement+statement).includes('schedule_overlap'),statement)
  for(const statement of ['B教室不得同场安排35人。','两间教室同时值守。','两间教室不同时开场。',
    '禁止两间教室同时进行。','不得两室同时使用。','若两间教室同时开场，主持人无法兼顾。','两场并行进行不可行。','不采用两间教室同时开场的方案。'])
    assert.deepEqual(scheduleIssues(workshop,arrangement+statement),[],statement)
})

test('不会重叠是对主方案的判断，既不能误删场次也不能代替实际时间校验',()=>{
  const answer='第一场09:00–10:15，40人。第二场10:30–11:45，40人，两场不会重叠。'
  assert.deepEqual(scheduleIssues(seats,answer),[])
  assert.deepEqual(scheduleIssues(seats,answer.replace('10:30–11:45','10:14–11:29')),['schedule_overlap'])
  assert.deepEqual(scheduleIssues(seats,'第二场10:14–11:29会重叠。'+answer),[])
})

test('明确要求排班且参数充分时拒绝缺场次、缺分配、无钟点或非法时间',()=>{
  for(const a of ['可行，保证全部参加。','每场40人，9:00至12:00均可。',good.split('。')[0],good.replaceAll('40人',''),
    good.replace('10:15','09:75'),good.replace('10:30','11:50')])
    assert.ok(scheduleIssues(plan,a).includes('schedule_missing'),a)
})

test('已知总时长或席位不可能满足时直接识别，允许指出矛盾与给出条件式替代方案',()=>{
  for(const q of [seats.replace('12:00','11:44'),seats.replace('80人','81人'),plan.replace('75分钟','83分钟')]) {
    assert.ok(scheduleIssues(q,'完全可行，能够同时满足。').includes('schedule_impossible'),q)
    assert.deepEqual(scheduleIssues(q,'原条件下无法同时满足。若延长时段或增加场次，可再安排。'),[])
  }
  assert.deepEqual(scheduleIssues(seats.replace('12:00','11:45'),good),[])
})

test('未提供时长时保留条件式判断，假设或被否决的做法不计为正式场次',()=>{
  const unknown='读者是单间容量两倍，两间教室错时使用，主持人到场半天。尚未确定每场时长和换场时间，请给出排班。'
  assert.deepEqual(scheduleIssues(unknown,'分两批，若每场时长T、换场G，主持人可用H，则需2T+G≤H。'),[])
  assert.deepEqual(scheduleIssues(plan,good+'若增派主持人，可加开一场12:00至13:00。'),[])
  assert.deepEqual(scheduleIssues(plan,'第二场10:10–11:25会重叠，不可采用。'+good),[])
  assert.deepEqual(scheduleIssues('上午9点至12点有空，写一份活动方案。','签到09:00-09:15，讲座09:15至10:30。'),[])
  assert.deepEqual(scheduleIssues('两场无需错时，9:00到12:00，每场75分钟。',good.replace('10:30–11:45','09:15–10:30')),[])
  assert.deepEqual(scheduleIssues('请写会议简报，说明今天客流量。',good),[])
})

test('读者与工作人员分开，原话的场时长支持整小时加分钟和下午钟点',()=>{
  const q='请排班，80人，每间教室最多容纳40人，主持人下午1点到4点，每场1小时15分钟，转场至少15分钟。'
  const a='共2名志愿者。每场40人。第一场下午1:00至2:15，第二场下午2:30至3:45。'
  assert.deepEqual(scheduleIssues(q,a),[])
  assert.deepEqual(scheduleIssues(q,a.replace('2:15','2:14')),['session_duration'])
  assert.deepEqual(scheduleIssues(q,a.replace('40人','39人')),['attendance'])
  assert.ok(scheduleIssues(q,a.replace('40人','41人')).includes('seat_capacity'))
  assert.deepEqual(scheduleIssues(plan,'共2名志愿者。'+good),[])
  assert.deepEqual(scheduleIssues(plan,'两场各40人，'+good.replaceAll('40人','1名志愿者')),[])
  assert.deepEqual(scheduleIssues(plan,good+'共计79名读者。'),['attendance'])
})

test('人数分配没有时段仍校验，条件不足不能自行推定必须安排两场或半天的长度',()=>{
  const q='报名70人，每间会议室最多容纳35名参会者，要求分两场，请安排。'
  assert.ok(scheduleIssues(q,'第一场36人，第二场34人。').includes('seat_capacity'))
  assert.ok(scheduleIssues(q,'分两场各34人，合计70人。').includes('attendance'))
  assert.ok(scheduleIssues(q,'第一场35人，第二场34人。').includes('attendance'))
  assert.deepEqual(scheduleIssues(q,'第一场35人，第二场35人。'),[])
  assert.deepEqual(scheduleIssues('报名人数是场地座位数两倍，两间教室容量待定，主持人只有半天。请给出具体排班。','需确认容量与每场时长。'),[])
})

test('总可用时间不足或分场超员，不能以“如不可行”掩盖主方案冲突',()=>{
  const q='须分为两场，严格错时。每场85分钟，换场至少11分钟，主持人总共只有3小时。'
  assert.ok(scheduleIssues(q,'主方案可行，如不可行，再另作安排。').includes('schedule_impossible'))
  assert.deepEqual(scheduleIssues(q,'原条件下无法完成，若至少延长1分钟，才有可能。'),[])
  assert.deepEqual(scheduleIssues(seats,'第一场09:00–10:15，40人。第二场10:30–11:45，40人。合计80人。'),[])
})

test('按每间容量与总人数分别计算，表格内主持人列不覆盖场次',()=>{
  const q='请排班。每间教室最多容纳40名读者，80人参加，两间错时。每场75分钟，换场至少15分钟，总时段9:00至12:00。'
  assert.deepEqual(scheduleIssues(q,good),[])
  assert.deepEqual(scheduleIssues(q,table.replaceAll('|第一场|','|第一场，主持人甲|')),[])
  const each=plan.replace('每间教室有40个座位','两间教室各有40个座位')
  assert.ok(scheduleIssues(each,good.replace('40人','41人')).includes('seat_capacity'))
  assert.ok(scheduleIssues(seats.replace('时间为09:00至12:00','主持人可用3小时'),good.replace('10:30–11:45','10:46–12:01')).includes('time_window'))
})

test('明确不要求错时则可并行，约定最短时长可增加但不能缩短',()=>{
  assert.deepEqual(scheduleIssues('每场至少60分钟，两室不要求严格错时。',good.replace('10:30–11:45','09:00–10:30')),[])
  assert.deepEqual(scheduleIssues('两场课每场至少60分钟。',good.replace('10:15','09:59')),['session_duration'])
  assert.deepEqual(scheduleIssues('每场至多75分钟，须错时。',good.replace('10:15','10:16')),['session_duration'])
})
