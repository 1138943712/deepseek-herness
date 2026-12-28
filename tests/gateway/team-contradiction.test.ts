import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { violatesFixedProcess } from '../../apps/gateway/team-contradiction.ts'
import { finalizeBrief } from '../../apps/gateway/team-numbers.ts'
import { matchesStructured, renderStructured, structuredPlan } from '../../apps/gateway/team-structured.ts'

const shift='请给出具体排班。共48人参加，每间教室有24个座位，两间教室必须错时使用，每间由专人值守，只有两名志愿者，每人只参加一场。主持人上午9点到12点，每场80分钟，换场至少20分钟。'
const late=shift.replace('20分钟','21分钟')
const budget='预算上限为500元，材料费120元、场地费250元、茶点费80元。请列出三项开支和合计。'
const over=budget.replace('500元','400元')
const fixed='活动流程为签到、导读、讨论、合影，流程及顺序不可更改。'

function reject(question:string,bodies:string[]) {
  const plan=structuredPlan(question)
  assert.ok(plan,question)
  for(const body of bodies) {
    assert.equal(renderStructured(question,body),undefined,body)
    assert.equal(matchesStructured(question,body+'\n'+plan.block),false,body)
    const reply=finalizeBrief(question,briefConstraints(question),body)
    assert.ok(reply.reason,body)
    assert.ok(!reply.answer.includes(body),body)
  }
}

function accept(question:string,bodies:string[]) {
  for(const body of bodies) {
    const answer=renderStructured(question,body)
    assert.ok(answer && answer.includes(body) && matchesStructured(question,answer),body)
  }
}

test('可行、时间不足分别约束正文结论，禁止用正文推翻全员参加结果',()=>{
  assert.equal(structuredPlan(shift)?.schedule?.feasible,true)
  assert.equal(structuredPlan(late)?.schedule?.feasible,false)
  reject(shift,['主持人无法在规定时段完成安排，全部读者不能参加。','时间不足，无法安排所有人参加。',
    '志愿者均无需到场，安排无人看守。','需放弃部分报名者。','请轮流值守。'])
  reject(late,['可在规定时段内顺利安排所有读者参加，无需额外时间。','仍可全员到场。','原安排完全可行。'])
  accept(late,['主持人可用时间不足，换场时间不能再压缩。','现有时段无法容纳全部读者，通知报名者并说明原因。'])
})

test('应急与备选分支不得更换原场次、延长时段、扩大容量或缩短换场',()=>{
  reject(shift,['若迟到，顺延活动至下午。','出现拥堵时则临时加座。','备用方案可扩大教室容量。',
    '遇到冲突可将主持人到场时间延长。','如遇缺岗就取消后场。','如需可临时扩大场地。','来不及时建议缩短每场。','若受阻可取消剩余场次。','如遇延误，换场时间可以忽略。',
    '每场可改为半小时。','如进度落后，临时合并场次。','人手不够时改为单场。','若有意外改为并场。',
    '若遇迟到，把换场间隔适当缩短。','换场不得压缩，必要时仍可将其取消。'])
  accept(shift,['提前核对签到名单，若遇拥堵，暂停放行并引导排队。','注意避免延期，不得取消场次或缩短换场时间。',
    '若遇迟到也不延长活动时间，按原排班值守。','提前复核时间，避免因迟到导致换场时间不足。'])
})

test('正负预算判断、分项去留和普通超支风险分开，不能用先否定后改口放宽约束',()=>{
  assert.equal(structuredPlan(over)?.budget?.feasible,false)
  reject(budget,['场地免费，全部经费用于宣传，茶点无需采购。','若物价上涨，可追加经费。','如经费不足就取消茶点。',
    '场地费全部免除。','固定开支已经超过预算。','严禁超支，但必要时允许调高预算。'])
  reject(over,['各项费用未超出预算。','不存在超支问题。','开支并未超出经费上限。','超支问题不存在。','目前仍在预算范围之内。','预算绰绰有余。','没有超过预算。','支出全部控制在预算内。','无须额外经费。'])
  accept(budget,['活动前核对报价，避免超支。','如遇超支风险，暂停采购并上报。','若经费不足，及时复核原始凭证。',
    '各项开支逐笔登记，不得突破预算。','价格波动可能导致超支，提前比价。'])
  accept(over,['当前预算不足，请先复核各项报价。'])
})

test('严格流程下排除显式调序及条件删减，活动风险措施不改变原步骤',()=>{
  reject(budget+fixed,['签到后先讨论再导读，结束时合影。','若时间不足可跳过导读。','备用流程改为讨论、签到、导读、合影。',
    '若现场拥挤，适当调整流程顺序。','如有延误则合并环节。'])
  accept(budget+fixed,['先签到，再导读，组织讨论，最后合影。','保持流程不变，遇冷场时由主持人提示讨论主题。',
    '遇到音响问题可调整音量，严禁调换流程顺序。'])
})

test('混合任务任一项不成立都不能笼统称可行，或在全部成立时改说不可行',()=>{
  reject(shift+budget,['不可行。','无法同时满足原条件。','备选方案：取消原定活动。'])
  reject(late+budget,['各项均可满足。','现有方案可行。'])
  reject(shift+over,['满足全部要求，完全可行。','没有超支。'])
  accept(shift+budget,['预先核查场地，安排主持人引导读者减少排队时间。','若有延期风险，先通知读者并说明原流程。'])
})

test('流程只按本轮明示的限制核对，未锁定的调整和否定提醒不拦截',()=>{
  for(const [question,body] of [
    [fixed,'如临时缺员，取消导读，讨论保留。'],
    ['请严格按照签到、分享、合影的顺序执行。','先分享，再签到，最后合影。'],
    ['流程为签到→导读→讨论，流程不得更改。','有需要时直接略过导读。'],
    ['必须依次完成签到、交流、合影。','先交流后签到。'],
    ['活动流程不能改变。','建议灵活调整现场流程。'],
    ['请勿更改流程和顺序。','如果时间紧张，重排原有流程。'],
  ]) assert.equal(violatesFixedProcess(question,body),true,body)
  for(const [question,body] of [
    ['写明活动流程，预算不得调整。','根据报名情况灵活调整流程。'],
    ['请拟定活动流程。','若时间不足可调整顺序。'],
    [fixed,'不得跳过导读。切勿调整原定流程。'],
    [fixed,'若担心合影耗时，先签到，再导读和讨论，最后合影。'],
    [fixed,'严禁先讨论再签到。'],
  ]) assert.equal(violatesFixedProcess(question,body),false,body)
})

test('未命中结构化模式时也核验必需步骤',()=>{
  const question='请制定活动方案。必须依次完成签到、交流、合影。'
  const clauses=briefConstraints(question)
  assert.equal(finalizeBrief(question,clauses,'先签到，遇到延误跳过交流，最后合影。').reason,'other')
  assert.equal(finalizeBrief(question,clauses,'先签到，再交流，最后合影。').reason,undefined)
})
