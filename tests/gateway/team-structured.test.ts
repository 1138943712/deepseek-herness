import assert from 'node:assert/strict'
import test from 'node:test'
import { budgetIssues, visibleLength } from '../../apps/gateway/team-budget.ts'
import { scheduleIssues } from '../../apps/gateway/team-schedule.ts'
import { matchesStructured, renderStructured, structuredPlan } from '../../apps/gateway/team-structured.ts'

const budget='为东篱书店拟定活动方案，写明东篱书店全名，预算不超过257.09元，列出三项开支及合计。'
const schedule='请给出具体排班。报名人数为单间教室座位数的两倍，每间教室有32个座位，两间教室必须错时使用且各需专人值守，只有两名志愿者。每人只参加一场，主持人下午1点到4点，每场70分钟，换场至少20分钟。'

test('可自主分配时明确标为建议，逐分核算，指定项目不得替换',()=>{
  const plan=structuredPlan(budget)
  assert.equal(plan?.kind,'budget')
  assert.equal(plan?.budget?.suggested,true)
  assert.equal(plan?.budget?.total,'231.38')
  assert.equal(plan?.budget?.balance,'25.71')
  assert.deepEqual(plan?.budget?.items.map(item=>item.amount),['77.13','77.13','77.12'])
  assert.doesNotThrow(()=>JSON.stringify(plan))
  const answer=renderStructured(budget,'邀请读者分享新书，遇到冷场由主持人先做导读。')
  assert.ok(answer && matchesStructured(budget,answer))
  assert.match(answer,/东篱书店[\s\S]*建议开支.*合计231.38元.*结余25.71元/u)
  assert.deepEqual(budgetIssues(budget,answer),[])
  const q=budget.replace('列出三项','列出茶水、场地和印刷三项')
  assert.deepEqual(structuredPlan(q)?.budget?.items.map(item=>item.label),['茶水','场地','印刷'])
  assert.equal(matchesStructured(q,answer),false)
})

test('已知明细保留标签和角分，原分项固定时如实显示差额，不用调低金额伪造可行性',()=>{
  const q='总预算上限为1,000元，印刷费２５０元５角、场地费六百元、茶点费149.50元。列出三项开支和合计。'
  const plan=structuredPlan(q)
  assert.equal(plan?.budget?.suggested,false)
  assert.deepEqual(plan?.budget?.items,[{label:'印刷费',amount:'250.5'},{label:'场地费',amount:'600'},{label:'茶点费',amount:'149.5'}])
  assert.equal(plan?.budget?.total,'1000')
  assert.equal(plan?.budget?.balance,'0')
  const over=q.replace('149.50','149.51')
  const result=structuredPlan(over)
  assert.equal(result?.feasible,false)
  assert.equal(result?.budget?.balance,'-0.01')
  const answer=renderStructured(over,'')
  assert.ok(answer && matchesStructured(over,answer))
  assert.match(answer,/茶点费149.51元.*合计1000.01元.*超支0.01元.*无法满足/u)
  assert.equal(matchesStructured(over,answer.replace('超支','结余')),false)
  assert.equal(renderStructured(over,'各项支出完全可行。'),undefined)
  const exact='预算上限为9007199254740993元，印刷费9007199254740992元、茶点费0.99元。'
  assert.equal(structuredPlan(exact)?.budget?.balance,'0.01')
})

test('预算中存在不明分项、单价、历史金额、条件金额、指定格式和不完整要求时不擅自补数',()=>{
  for(const q of ['拟定活动方案，列出三项开支和合计。','活动预算100元。','预算200元，印刷50元，茶水待定，列出三项开支。',
    '预算200元，纸20、笔30、印刷50元。','预算200元，纸20元，印刷费待定。','预算200元，茶水5元/人，印刷50元。',
    '预算200元，茶水50元，若下雨雨伞80元。','去年的预算200元，列出三项开支。','请解释“预算200元，列出三项开支”。',
    '预算200元，预算300元，列出三项开支。',budget+'按表格输出。',budget+'用JSON回复。',budget+'严格写二十字。'])
    assert.equal(structuredPlan(q),undefined,q)
})

test('核算段和正文共用全文字数，保留带数字的原名，禁用表格时仍可走普通文本',()=>{
  const name='七里123书店'
  const q=budget.replaceAll('东篱书店',name)+'全篇约一百字，禁止使用表格。'
  const plan=structuredPlan(q)
  assert.ok(plan)
  assert.equal(plan.bodyMin+visibleLength(plan.block),80)
  assert.equal(plan.bodyMax+visibleLength(plan.block),120)
  for(const n of [79,80,120,121]) {
    const body=name+'。'+'文'.repeat(n-visibleLength(plan.block+name+'。'))
    const answer=renderStructured(q,body)
    if(n===79 || n===121) assert.equal(answer,undefined)
    else {
      assert.ok(answer && matchesStructured(q,answer))
      assert.equal(visibleLength(answer),n)
      assert.equal(answer.split(name).length,2)
    }
  }
  assert.equal(renderStructured(budget,'东篱书店文化有限公司发布海报。'),undefined)
})

test('错时等容排班明确起止、每室值守、每人一场和总用时，校验结果不信任上次计算的对象',()=>{
  const plan=structuredPlan(schedule)
  assert.equal(plan?.feasible,true)
  assert.equal(plan?.schedule?.total,64)
  assert.equal(plan?.schedule?.required,160)
  assert.equal(plan?.schedule?.available,180)
  assert.deepEqual(plan?.schedule?.slots,[
    {start:780,end:850,people:32,room:'教室A',volunteer:'志愿者甲'},
    {start:870,end:940,people:32,room:'教室B',volunteer:'志愿者乙'},
  ])
  const answer=renderStructured(schedule,'入口按名单核验，引导读者错峰离场。')
  assert.ok(answer && matchesStructured(schedule,answer))
  assert.deepEqual(scheduleIssues(schedule,answer),[])
  assert.match(answer,/13:00–14:10，32人[\s\S]*14:30–15:40，32人[\s\S]*总用时160分钟.*余20分钟/u)
  for(const draft of [answer.replace('14:30','14:29'),answer.replace('志愿者乙','志愿者甲'),answer.replace('32人','31人'),answer+'若有意外改为并场。'])
    assert.equal(matchesStructured(schedule,draft),false)
  plan.schedule.slots[0].people=99
  assert.equal(matchesStructured(schedule,answer),true)
})

test('不足整批时只分配实际余量，时间刚好用满与多一分钟分别判定',()=>{
  const q='具体排班，91人报名，每间教室35座，错时，下午1点至4点半，每场60分钟，换场至少15分钟。'
  const plan=structuredPlan(q)
  assert.deepEqual(plan?.schedule?.slots.map(s=>s.people),[35,35,21])
  assert.equal(plan?.schedule?.required,210)
  assert.equal(plan?.schedule?.available,210)
  assert.match(renderStructured(q,'')??'',/15:30–16:30，21人.*\n.*恰好用满.*全员可参加/u)
  const late=schedule.replace('至少20分钟','至少41分钟')
  const result=structuredPlan(late)
  assert.equal(result?.feasible,false)
  assert.deepEqual(result?.schedule?.slots,[])
  assert.match(renderStructured(late,'')??'',/总用时181分钟.*可用180分钟.*还差1分钟.*不可行/u)
  assert.equal(renderStructured(late,'全员可以参加。'),undefined)
  assert.equal(structuredPlan(q+'要求每场人数相同。'),undefined)
  const tooFew='请排班，91人报名，分两场，每间教室35座，错时，下午1点至5点，每场60分钟，换场15分钟。'
  assert.match(renderStructured(tooFew,'')??'',/最多容纳70人，缺21个名额，无法同时满足/u)
})

test('人数、资源或时间不充分时交给条件答复；不猜人数、座位、轮休、跨日或换场',()=>{
  for(const q of [schedule.replace('两倍','若干倍'),schedule.replace('32个座位','待定座位'),
    schedule.replace('下午1点到4点','只能到场半天'),schedule.replace('换场至少20分钟','换场待定'),
    schedule.replace('两名志愿者','一名志愿者'),schedule.replace('每场70分钟','每场最多70分钟'),
    schedule.replace('下午1点到4点','晚上9点到次日1点'),schedule+'每人都必须参加两场。',schedule+'不得分批。',
    schedule+'两个教室分别有30座和40座。',schedule+'志愿者必须轮休。'])
    assert.equal(structuredPlan(q),undefined,q)
})

test('混合任务同时核算两个问题，不以截断、删除错误句或丢掉缺条件的一半冒充通过',()=>{
  const q=budget+schedule
  assert.equal(structuredPlan(q)?.kind,'combined')
  const answer=renderStructured(q,'提前核实读者名单，若遇排队，安排引导并暂停放行。')
  assert.ok(answer && matchesStructured(q,answer))
  assert.match(answer,/合计231.38元[\s\S]*总用时160分钟/u)
  assert.equal(structuredPlan(q.replace('32个座位','待定座位')),undefined)
  for(const body of ['   ','我无法回答。','活动已完成。','备用方案可改成同时开放。','若迟到，缩短换场间隔。','追加预算。','换场缩减至十分钟。',
    '改成１００人。','茶点费200元。','不可行。','前期宣传。\n|费用|人数|\n|---|---|'])
    assert.equal(renderStructured(q,body),undefined,body)
})

test('另段逐字重复的计算结果可去重，任何不同、部分拷贝或省略正文都不放行',()=>{
  const q='请制定一份讲座方案，预算上限为500元，列出三项开支及合计。'
  const plan=structuredPlan(q)
  assert.ok(plan)
  const body='签到后围绕主题分享，话筒故障时主持人调整听众位置。'
  const answer=body+'\n'+plan.block
  assert.equal(renderStructured(q,answer),answer)
  assert.equal(renderStructured(q,answer.replace('450元','449元')),undefined)
  assert.equal(renderStructured(q,answer.slice(0,-1)),undefined)
  assert.equal(renderStructured(q,'\n'+plan.block),undefined)
})
