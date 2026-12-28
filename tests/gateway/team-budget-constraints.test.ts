import assert from 'node:assert/strict'
import test from 'node:test'
import {budgetIssues} from '../../apps/gateway/team-budget.ts'
import {briefConstraints} from '../../apps/gateway/team-constraints.ts'
import {checkDelivery,finalizeBrief} from '../../apps/gateway/team-numbers.ts'
import {structuredPlan,renderStructured} from '../../apps/gateway/team-structured.ts'

const base='请为儿童阅读日制定一份活动方案和风险应对。预算上限为600元，列出三项开支和合计。'
const limited=base+'开支只能是场地费、茶点费和印刷费，禁止购买饮用水。'
const details='印刷费100元，场地费200元，茶点费150元，合计450元。'
const workflow='邀请孩子轮流朗读，拥挤时分组入场。'

test('开支明确限定时按原科目逐分分配，正文也不能安排禁购项',()=>{
  const plan=structuredPlan(limited)
  assert.deepEqual(plan?.budget?.items.map(item=>item.label),['场地费','茶点费','印刷费'])
  assert.equal(plan?.budget?.total,'540')
  const result=renderStructured(limited,workflow)
  assert.ok(result)
  assert.doesNotMatch(result,/饮用水|活动物料|宣传印刷/u)
  assert.ok(renderStructured(limited,workflow+'不购买饮用水。'))
  for(const extra of ['现场购买饮用水。','提前采购饮用水。','若天气炎热，另购饮用水。'])
    assert.equal(renderStructured(limited,workflow+extra),undefined,extra)
})

test('不同清单位置与分隔符共用同一约束，单独禁购时不套用默认科目',()=>{
  for(const q of [base+'支出仅限于海报、场租及文具。',base+'三项开支分别为：海报、场租与文具。',
    base+'指定科目为海报、场租和文具。',base.replace('列出三项','列出海报、场租和文具三项'),
    base+'三项开支：海报、场租和文具。',base+'项目为海报、场租、文具。',base+'仅限海报、场租和文具。',
    base+'只允许购买海报、场租和文具。'])
    assert.deepEqual(structuredPlan(q)?.budget?.items.map(item=>item.label),['海报','场租','文具'],q)
  for(const extra of ['严禁采购茶点和饮用水。','不要买饮用水。','禁购饮用水。','不含饮用水。','不准买饮用水。']) {
    const q=base+extra
    assert.equal(structuredPlan(q),undefined)
    assert.ok(budgetIssues(q,details.replace('茶点费','饮用水费')).length)
    assert.deepEqual(budgetIssues(q,details.replace('茶点费','租赁费')),[])
  }
})

test('普通交付逐项核对，不接受合计相同的替换、重复、越权采购或未核实的限制',()=>{
  const prompt=limited+'请用表格作答。'
  assert.equal(structuredPlan(prompt),undefined)
  assert.deepEqual(budgetIssues(prompt,details),[])
  assert.deepEqual(budgetIssues(prompt,'| 科目 | 金额（元） |\n|---|---|\n| 茶点费 | 50 |\n| 场地费 | 200 |\n| 印刷费 | 100 |\n| 合计 | 350 |'),[])
  for(const bad of [details.replace('茶点费','饮用水'),details.replace('茶点费','海报费'),
    details.replace('印刷费','场地费'),details+'现场再买饮用水。',details+'再购买海报。']) {
    const issues=checkDelivery(prompt,briefConstraints(prompt),bad)
    assert.ok(issues.length)
    assert.doesNotMatch(issues.join(''),/饮用水|场地费|海报费|印刷费|儿童|450/u)
    assert.equal(finalizeBrief(prompt,briefConstraints(prompt),bad).reason,'budget')
  }
  for(const q of [base+'开支只能是茶点费、场地费或印刷费。',base+'开支只能是“待选科目”。',
    limited.replace('印刷费','饮用水费'),limited.replace('印刷费','茶点费'),limited.replace('和印刷费',''),
    base+'禁止购买任何饮品。',base+'只允许购买待定科目。']) {
    assert.equal(structuredPlan(q),undefined,q)
    assert.ok(budgetIssues(q,details).length,q)
  }
})

test('条件和原价不得当作确定的上限或固定明细，不能冒用默认开支',()=>{
  for(const q of ['若下雨，预算上限为600元，列出三项开支和合计。','原价：预算600元，列出三项开支和合计。',
    base+'如遇暴雨，租赁费200元、茶点费150元、印刷费100元。',base+'原价：租赁费200元、茶点费150元、印刷费100元。',
    base+'当人数超过三十时，场地费200元。',base+'如有需要：茶点费100元。',base+'原价暂未确定。',
    base+'场地费原价为500元，实际报价未定。']) {
    assert.equal(structuredPlan(q),undefined,q)
    assert.ok(budgetIssues(q,details).length,q)
  }
  const plain=base+'若遇暴雨，安排室内阅读。'
  assert.ok(structuredPlan(plain))
  assert.deepEqual(budgetIssues(plain,details),[])
})

test('明确原分项金额依科目核对，调整顺序不改价，普通路径不能调换价格或挪用科目',()=>{
  const q=base+'场地费200元、茶点费150元、印刷费100元。请按表格列出。'
  assert.equal(structuredPlan(q),undefined)
  assert.deepEqual(budgetIssues(q,details),[])
  assert.ok(budgetIssues(q,details.replace('100','200').replace('场地费200','场地费100')).length)
  assert.ok(budgetIssues(q,details.replace('印刷费','礼品费')).length)
  const uncapped='费用只能是印刷费、场地费、茶点费，禁止购买饮用水。'
  assert.deepEqual(budgetIssues(uncapped,details),[])
  assert.ok(budgetIssues(uncapped,details.replace('印刷费','礼品费')).length)
})
