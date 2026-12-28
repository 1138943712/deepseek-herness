import assert from 'node:assert/strict'
import test from 'node:test'
import { budgetIssues, lengthRule, visibleLength } from '../../apps/gateway/team-budget.ts'

const question='请拟一份春季活动方案，预算上限为500元，列出三项开支和合计。'
const expenses='印刷150元、茶点250元、布置80元'
const brief='主题“春声”，约20人、90分钟。'

test('按当前用户的预算上限校验实际分项与声称合计，避免超支被虚报的合计掩盖',()=>{
  assert.deepEqual(budgetIssues(question,brief+'预算上限500元，三项开支：'+expenses+'，合计480元，结余20元。'),[])
  assert.deepEqual(budgetIssues(question,expenses+'，总计479.99元。'),['budget_mismatch'])
  assert.deepEqual(budgetIssues(question,'材料100元、茶点200元、布置200元，合计500元。'),[])
  assert.deepEqual(budgetIssues(question,'材料100.01元、茶点200元、布置200元，合计500元。'),['budget_mismatch','budget_limit'])
  assert.deepEqual(budgetIssues('预算不超过五百元','场地300元，茶歇201元。'),['budget_limit'])
  assert.deepEqual(budgetIssues('预算不得超过500元','预计总支出501元。'),['budget_limit'])
  assert.deepEqual(budgetIssues('预算上限500元','预算600元。'),['budget_limit'])
})

test('合计中的约数和币种说明不另算开支，仍逐分核对总额、上限及项数',()=>{
  const items='纸100元、笔200元、场地100元，'
  for(const label of ['合计约','合计：约','共计人民币','费用合计约为','总计：约为人民币']) {
    assert.deepEqual(budgetIssues(question,items+label+'400元。'),[],label)
    assert.deepEqual(budgetIssues(question,items+label+'399.99元。'),['budget_mismatch'],label)
    assert.deepEqual(budgetIssues(question,items+label+'500.01元。'),['budget_mismatch','budget_limit'],label)
    assert.deepEqual(budgetIssues(question,'纸100元、笔200元，'+label+'300元。'),['budget_items'],label)
  }
  for(const tail of ['剩余60元','预算内尚余60元']) {
    const q=question.replace('500元','460元')
    assert.deepEqual(budgetIssues(q,items+'合计约400元，'+tail+'。'),[],tail)
    assert.deepEqual(budgetIssues(q,items+tail+'。'),['budget_items'],tail)
  }
  assert.deepEqual(budgetIssues(question,items+'另购器材约100元，合计500元。'),['budget_items'])
})

test('金额用精确定点数，包括中文角分、全角标点、千分位和零金额',()=>{
  for(const text of ['纸0.10元、笔0.20元、场地0元，合计0.3元','纸一角，笔贰角，场地零元，共计三角',
    '纸１元２角３分、笔八角、场地零元，合计二元零三分。','纸100元、笔贰佰元、场地一百五十元，总计四百五十元'])
    assert.deepEqual(budgetIssues(question,text),[],text)
  assert.deepEqual(budgetIssues('总预算 1,000.50 元','场租￥980.50，材料20.01元，合计1,000.51元。'),['budget_limit'])
  assert.deepEqual(budgetIssues('经费上限三元','水一元五角，纸1.49元，共三元。'),['budget_mismatch'])
  assert.deepEqual(budgetIssues('预算上限9007199254740992元','合计9007199254740992.01元。'),['budget_limit'])
})

test('明确要求分项及总额时，缺项、缺金额、未汇总不能当成零通过',()=>{
  for(const text of ['总计480元。','印刷150元，茶点250元，布置待定。合计400元。',expenses,
    '印刷150元、茶点250元、布置80元、备用金10元，共计490元','预算500元，三项金额待定。'])
    assert.deepEqual(budgetIssues(question,text),['budget_items'],text)
  assert.deepEqual(budgetIssues('分列 2 笔费用并给出总额','场地300元、材料100元。'),['budget_items'])
  assert.deepEqual(budgetIssues('活动经费上限500元，拟定流程','具体开支按场地和人数确认。'),[])
})

test('只核对主方案独立开支，不累计预算、余量、单价、分钟和条件式备选',()=>{
  for(const text of [
    '9:05签到，用时15分钟。计划预算500元。'+expenses+'，合计480元。较上限节省20元。',
    '备选方案：改租场地600元。主方案：'+expenses+'。总计480元。',
    expenses+'，总计480元（不超过500元）。如更换场地，可另选650元套餐。',
    '印刷费5元/份×30份=150元，茶点250元、布置80元，合计480元。若获增加预算，可改选售价600元的新方案。',
    '原价600元，实际开支：'+expenses+'。总计480元，剩20元。'])
    assert.deepEqual(budgetIssues(question,text),[],text)
  for(const source of ['谈一谈降本办法','不设预算上限，介绍活动','请解释“预算不超过20元”的含义','去年的预算500元，今年重新拟报'])
    assert.deepEqual(budgetIssues(source,'开支600元，合计700元。'),[],source)
})

test('列表与表格按金额列核对，重复表尾汇总不重复计入项数',()=>{
  const table='| 项目 | 数量 | 单价（元） | 小计（元） |\n| --- | --- | --- | --- |\n'+
    '| 印刷 | 30 | 5 | 150 |\n| 茶点 | 50 | 5 | 250 |\n| 布置 | 1 | 80 | 80 |\n| 合计 | | | **480** |'
  assert.deepEqual(budgetIssues(question,table+'\n总计480元。'),[])
  assert.deepEqual(budgetIssues(question,table.replace('**480**','**481**')),['budget_mismatch'])
  const list='**预算明细**\n1. 材料：150 元\n2. 茶点：250 元\n3. 布置：80 元\n**合计 480 元**'
  assert.deepEqual(budgetIssues(question,list),[])
  assert.deepEqual(budgetIssues(question,list.replace('250','260')),['budget_mismatch'])
})

test('约数闭区间按可见字符计，过短、过长与单字误差均能定位',()=>{
  for(const n of [159,160,200,240,241])
    assert.deepEqual(budgetIssues('为书局拟定读书会方案，约两百字。','字'.repeat(n)),n<160||n>240?['length_limit']:[],String(n))
  assert.deepEqual(budgetIssues('请写 10 字左右','## **正文**\n- 数字 １２\n- [示例](https://example.invalid)'),[])
  assert.deepEqual(budgetIssues('请严格写5字','甲😀乙1。'),[])
  for(const [prompt,text] of [['字数控制在4至6字','文'.repeat(3)],['全文不得超过五字','甲1，乙2。'],
    ['不少于5字','文'.repeat(4)],['控制在四字以内','文字123'],['请写10字左右','文'.repeat(13)]])
    assert.deepEqual(budgetIssues(prompt,text),['length_limit'],prompt)
  for(const prompt of ['不少于4字','不超过4字','4到6字','最多四字','约五字','至少四字','必须正好4字'])
    assert.deepEqual(budgetIssues(prompt,'四个汉字'),[],prompt)
})

test('未明确约束、节选篇幅和否定要求不强加给全文，跨轮调用不共享状态',()=>{
  const answer='共计100元。'
  for(const text of ['无字数要求','不要求约200字','引用“最多2字”并解释','选一篇约200字的诗歌朗读','标题不超过4字，另写活动流程','保留这段100字简介'])
    assert.deepEqual(budgetIssues(text,answer),[],text)
  assert.deepEqual(budgetIssues('预算上限80元，至少九字。',answer),['budget_limit','length_limit'])
  assert.deepEqual(budgetIssues('预算100元，最多20字。',answer),[])
})

test('校验角色可查看本人原题的字数范围、可见长度和缺失金额，无全局状态',()=>{
  const prompt='为青竹书局的周末读书会做一份方案并列出风险应对，需包含青竹书局全名，约两百字，预算上限为500元，列出三项开支和合计，禁止使用表格。'
  assert.deepEqual(lengthRule(prompt),{min:160,max:240})
  assert.deepEqual(lengthRule('正文至少100字且最多写150字'),{min:100,max:150})
  assert.deepEqual(lengthRule('请撰写约151字'),{min:121,max:181})
  assert.equal(lengthRule('不限制字数'),undefined)
  assert.equal(visibleLength('## **方案**\n- 甲12 + 乙3。'),9)
  assert.deepEqual(budgetIssues(prompt,'青竹书局的计划。'),['budget_items','length_limit'])
  assert.deepEqual(budgetIssues(prompt,'字'.repeat(200)),['budget_items'])
  const main='若人手不足，改为分批。预算500元，三项开支：'+expenses+'，合计480元。'
  assert.deepEqual(budgetIssues(prompt,main+'字'.repeat(160-visibleLength(main))),[])
  assert.deepEqual(budgetIssues(prompt,main+'字'.repeat(159-visibleLength(main))),['length_limit'])
})

test('明确预算、单价明细及并列上下界分别核验，不因同句条件豁免后续主方案',()=>{
  assert.deepEqual(budgetIssues('请写不少于20字且不得超过30字的方案。','字'.repeat(31)),['length_limit'])
  assert.deepEqual(budgetIssues('经费最多为40元','若费用不够，优先借用。物料20元，茶歇21元。'),['budget_limit'])
  assert.deepEqual(budgetIssues(question,'印刷150元（每份5元），茶歇250元，场地80元，合计480元'),[])
  assert.deepEqual(budgetIssues(question,'海报150元，茶歇250元，场地80元。合计150+250+80=480元。'),[])
  assert.deepEqual(budgetIssues(question,'印刷150元，茶歇250元，布置80元。合计480元。备选方案：另租场地600元。'),[])
  assert.deepEqual(budgetIssues(question,'印刷150元，茶歇250元，布置80元。合计480元。若天气不佳，改租场地600元。'),[])
})

test('预算对照和单价公式不是新增开支，独立合计公式仍核对末值',()=>{
  for(const text of [
    '茶水100元，鲜花200元，点心150元，合计：100 + 200 + 150 = 450元。',
    '物料费10份×10元=100元，其他用品100元，文具150元，合计350元。',
    '物料100元（10份×10元），其他用品100元，文具150元，合计350元。',
    '材料预算100元，餐饮预算100元，教材预算150元，合计350元。',
    '预算：材料100元+咖啡100元+场地180元=380元。',
    ...['未超500元预算。','符合500元预算。','（≤500元）。','低于限额500元。','比500元预算少170元。']
      .map(tail=>'场租100元，茶水200元，布置30元，合计330元'+tail),
  ]) assert.deepEqual(budgetIssues(question,text),[],text)
  assert.deepEqual(budgetIssues(question,'材料100元+咖啡100元+场地180元=379元。'),['budget_mismatch'])
  assert.deepEqual(budgetIssues('不必列出三项费用和合计','预算另行安排。'),[])
})
