import assert from 'node:assert/strict'
import test from 'node:test'
import { localNotice } from '../../apps/gateway/chat-service.ts'
import { allowedImages } from '../../apps/gateway/image-agent.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { needsTaskHistory, parseTask, unparsedTeamList } from '../../apps/gateway/task-context.ts'
import { autoBriefRoute, declinesBriefTeam } from '../../apps/gateway/team-route.ts'
import { analyze, memoryDirectives } from '../../packages/contracts/memory-rules.ts'

const plan='请给林间书社读书会方案和风险应对，写出林间书社全名。'
const schedule='为林间书社制定一份读书会实施计划，写明林间书社全名。已报名的读者是场地座位数的两倍，只有两名志愿者，两间教室必须错时使用且都需专人值守，读者须全部参加，主持人只能到场半天。请给出具体排班并核对各项约束能否同时满足，说明取舍。'

test('额外调用、单次额度和明确拒绝协作优先于方案分工',()=>{
  for(const restriction of ['只允许调用一次模型','最多调用一次','限制最多一次请求','本轮限一次调用','只调一次模型',
    '请只发起一次请求','只能调用 １ 次','模型请求不得超过两次','不再请求第二次','别额外复核','不要并行',
    '不额外请求','不能调用其他智能体','只开一个 agent','不要启动多智能体协作','不要交给其他模型','一次调用即可',
    '不调用其他模型','别分工','请你独自完成','关闭团队协作','禁止并行请求','无需额外校验']) {
    for(const text of [restriction+'，'+plan,schedule+restriction]) {
      assert.ok(declinesBriefTeam(text),text)
      assert.equal(autoBriefRoute(text),undefined,text)
    }
  }
})

test('活动的硬约束不会误作禁用协作，仍走受限文字核验且不授予图片操作',()=>{
  assert.equal(autoBriefRoute(schedule),'assess')
  for(const condition of ['志愿者仅一名','主持人只有一位','禁止两间教室同时使用','两室不得并行开放','两间教室禁止并行',
    '两间教室不要同时开放','请勿增派志愿者','禁止增派人手','不要超过 100 字','禁止使用表格','不要用代码块']) {
    const text=condition+'，'+plan
    assert.equal(autoBriefRoute(text),'parallel',text)
    assert.equal(autoBriefRoute(schedule+condition),'assess',condition)
    assert.deepEqual(allowedImages(text,2),[])
  }
  for(const text of ['禁止使用表格，按我的偏好写活动方案与风险','改写上文方案和风险，不要用表格',
    '请结合附件策划活动和风险应对','转述这段话：禁止增派志愿者，请写活动方案和风险应对',
    '请生成一张猫的插画','请用表格输出活动方案和风险']) assert.equal(autoBriefRoute(text),undefined,text)
  assert.equal(intentRoute('请生成一张猫的插画'),'image')
})

test('仅明确的策划委托将独立预算条款视为业务条件，完整原话不触发清单或引用',()=>{
  for(const cap of ['预算不得超过500元','预算上限为 500 元','总预算500元','预算不能超过五百元','预算最多1,000.50元']) {
    for(const text of [cap+'，'+plan,schedule+cap]) {
      assert.equal(intentRoute(text),'chat',text)
      assert.equal(intentRoute('协作处理：'+text),'chat',text)
      assert.equal(needsTaskHistory(text),false)
      assert.equal(parseTask(['甲1盒，乙2盒',text]),undefined)
      assert.equal(unparsedTeamList(text),false)
      assert.equal(autoBriefRoute(text),text.endsWith(cap)?'assess':'parallel',text)
    }
  }
  for(const text of ['甲3盒，乙2盒','商品A一份，商品B两份','甲300元，乙200元','甲3盒乙2盒','PJ-1234:10盒']) {
    const mixed=text+'，预算不得超过500元，'+plan
    assert.ok(parseTask([mixed])?.clarify,mixed)
    assert.equal(autoBriefRoute(mixed),undefined)
  }
  assert.deepEqual(parseTask(['总预算500元，备用金100元，合计'])?.input.rows.map(r=>r.quantity),['500','100'])
})

test('受托策划中独立的活动费明细和预算共同作为约束，普通金额、商品或隐私资料仍拦截',()=>{
  const q='为云台书店制定一份阅读活动方案并分析风险。预算上限为390元，材料费70元、场地费180元、茶点费90元。请列出三项开支和合计，计算剩余金额。'
  for(const text of [q,'请为市集拟定活动方案和风险应对。经费最多500元，印刷费：３７.７０元，茶歇费用98元，交通费100元。请列出三项开支和合计。',
    '请给长青书社写读书活动方案和风险应对。预算不超过七百元。材料费三十元、场地费二百元、茶点费八十元，列出三项开支和合计。']) {
    assert.equal(intentRoute(text),'chat',text)
    assert.equal(intentRoute('协作处理：'+text),'chat',text)
    assert.equal(autoBriefRoute(text),'parallel',text)
    assert.equal(unparsedTeamList(text),false)
    assert.equal(needsTaskHistory(text),false)
    assert.equal(parseTask(['茶点费600元，印刷费40元',text]),undefined)
    assert.deepEqual(allowedImages(text,2),[])
  }
  for(const extra of ['甲3盒，乙2盒','商品A80元','商品费80元','备用金50元','场地费80元甲2盒','材料费50件','PJ-234:30盒']) {
    assert.ok(parseTask([q+extra])?.clarify,extra)
    assert.equal(autoBriefRoute(q+extra),undefined,extra)
  }
  for(const text of [q.replace('预算上限为390元，',''),q.replace('三项开支和',''),
    q.replace('为云台书店制定一份阅读活动方案并分析风险','请核对已有方案')]) {
    assert.ok(unparsedTeamList(text),text)
    assert.equal(autoBriefRoute(text),undefined,text)
  }
  const raw='材料费70元，场地费180元，茶点费90元，合计'
  assert.deepEqual(parseTask([raw])?.input.rows.map(row=>row.quantity),['70','180','90'])
  const sensitive='客户花名册：合成甲、合成乙。'+q
  assert.match(localNotice(sensitive,true,'mock-only')??'',/没有外发/u)
  assert.equal(autoBriefRoute(sensitive),undefined)
  assert.equal(parseTask([sensitive]),undefined)
})

test('策划委托中的星期与交付份数不构成清单，其他数量及敏感资料仍保留拦截',()=>{
  const event='为松石书局的周六散文读书会做一份方案并列出风险应对，需包含松石书局全名，约两百字，预算上限为460元，列出三项开支和合计，禁止使用表格。'
  for(const day of ['周六','周末','本周五','星期三','礼拜二','周6']) {
    const text=event.replace('周六',day)
    assert.equal(intentRoute(text),'chat',text)
    assert.equal(intentRoute('协作处理：'+text),'chat',text)
    assert.equal(autoBriefRoute(text),'parallel',text)
    assert.equal(parseTask(['甲3盒，乙2盒',text]),undefined,text)
    assert.equal(needsTaskHistory(text),false,text)
  }
  for(const list of ['甲3盒，乙2盒，','甲3盒乙4盒','甲3乙4','商品A一份，商品B两份，','PJ-1234:10盒，']) {
    assert.ok(parseTask([list+event])?.clarify,list)
    assert.equal(autoBriefRoute(list+event),undefined,list)
  }
  const privateText='员工花名册：合成甲、合成乙，'+event
  assert.match(localNotice(privateText,true,'mock-only')??'',/没有外发/u)
  assert.equal(autoBriefRoute(privateText),undefined)
})

test('明确策划的独立容量、场次和换场时长不触发清单，混入商品仍须澄清',()=>{
  const event='为溪桥书社制定一份读书会实施计划，写明溪桥书社全名。已报名的读者是单间教室座位数的两倍，每间教室有40个座位，只有两名志愿者，两间教室必须错时使用且都需专人值守，读者须全部参加，主持人只能到场半天（上午9点到12点），每场75分钟，换场至少15分钟。请给出具体排班并核对各项约束能否同时满足，说明取舍。'
  for(const text of [event,'请制定讲座排班计划。会场座位40个，单场时长 1.5 小时，场间休息至少十五分钟。请说明取舍。',
    '教室有 32 个座位，活动时长2小时，换场时间不得少于 10 分钟。请为讲座制定实施计划。']) {
    assert.equal(intentRoute(text),'chat',text)
    assert.equal(autoBriefRoute(text),'assess',text)
    assert.equal(needsTaskHistory(text),false)
    assert.equal(parseTask(['甲1盒，乙2盒',text]),undefined)
    assert.deepEqual(analyze(text).candidates,[])
    assert.deepEqual(memoryDirectives(text).overrides,[])
    assert.equal(memoryDirectives(text).inquiry,false)
    assert.equal(unparsedTeamList(text),false)
    assert.deepEqual(allowedImages(text,2),[])
  }
  for(const list of ['甲3盒，乙2盒','饮料40个','换场用品15件','活动时长2小时水杯5个','PJ-1234:10盒']) {
    const mixed=event+list
    assert.ok(parseTask([mixed])?.clarify,mixed)
    assert.equal(autoBriefRoute(mixed),undefined,mixed)
  }
  assert.deepEqual(parseTask(['换场15分钟，休息20分钟，合计'])?.input.rows.map(r=>r.quantity),['15','20'])
})

test('名册在普通文字、协作前缀和清单历史入口均被挡住，不回显个人内容',()=>{
  for(const source of ['客户花名册 合成甲、合成乙','员\u200b工名 册 合成甲 合成乙','客人清单 合成甲、合成乙',
    '花名册：合成甲、合成乙','员工名册：合成甲12盒，合成乙17盒']) {
    for(const text of [source,source+'，'+plan,'协作处理：'+source+'，'+plan]) {
      assert.match(localNotice(text,true,'mock-only')??'',/没有外发/u)
      assert.equal(parseTask([text]),undefined)
      assert.equal(parseTask([text,'继续']),undefined)
      assert.equal(autoBriefRoute(text),undefined)
    }
  }
  for(const text of ['如何设计员工花名册？','请为客户策划分享会，列出风险应对']) {
    assert.equal(localNotice(text,true,'mock-only'),undefined)
  }
})

test('明确策划任务里的主持人占座是排班条件，商品数量与普通清单仍走清单处理',()=>{
  const plan='为青禾书社制定一份读书会实施计划。共60名读者参加，每间教室有30个座位，两间教室必须错时使用。主持人上午9点到12点，每场70分钟，换场至少20分钟。给出具体排班，说明是否可行。'
  for(const clause of ['主持人占用一个座位','每场主持人须占1席']) {
    const q=plan+clause+'。'
    assert.equal(intentRoute(q),'chat')
    assert.equal(autoBriefRoute(q),'assess')
    assert.ok(parseTask([q+'商品三盒、茶叶两份'])?.clarify)
  }
  assert.equal(intentRoute('座椅3个、坐垫5个，合计'),'task')
})
