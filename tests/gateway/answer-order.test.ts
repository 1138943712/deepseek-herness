import assert from 'node:assert/strict'
import test from 'node:test'
import { checkOrder } from '../../apps/gateway/answer-order.ts'

const data='甲17盒，乙29盒'
const first='清单先给汇总，再列明细'
const last='清单先列明细，再给汇总'
test('同单位清单核实每个数量与合计，已按偏好排列的答复原样交付',()=>{
  const answer='**合计 46 盒**\n\n甲：17 盒\n乙：29 盒'
  assert.deepEqual(checkOrder('请整理清单。'+data,answer,first),{answer,used:true})
  const details='甲17盒，乙29盒。合计46盒。'
  assert.deepEqual(checkOrder('整理上面两笔订单',details,last,data),{answer:details,used:true})
})
test('顺序相反时仅移动已核对的独立汇总，两个方向均不添加或删除数量项',()=>{
  const start='合计 46 盒。'
  const lines='甲17盒，乙29盒。'
  assert.deepEqual(checkOrder('整理上面的订单',lines+start,first,data),{answer:start+'\n'+lines,used:true})
  assert.deepEqual(checkOrder(data,start+'\n'+lines,last),{answer:lines+'\n'+start,used:true})
  assert.deepEqual(checkOrder(data,'甲：17盒\n乙：29盒\n**共计 46 盒**',first),
    {answer:'**共计 46 盒**\n甲：17盒\n乙：29盒',used:true})
  assert.deepEqual(checkOrder('丙12包，丁13包','丙12包\n丁13包\n合计25包',first),
    {answer:'合计25包\n丙12包\n丁13包',used:true})
})
test('不拆表格或公式，不替换原答复的错误数量，无法证明顺序时不登记使用',()=>{
  for(const answer of ['合计47盒。甲17盒，乙29盒。','合计46盒。甲29盒，乙17盒。',
    '合计146盒。甲17盒，乙29盒。','合计46盒。甲-17盒，乙29盒。','只列甲17盒',
    '甲17盒+乙29盒=46盒','|甲|17盒|\n|乙|29盒|\n|合计|46盒|',
    '甲17盒，乙29盒。\n合计46盒，暂不包括退货。','甲17盒，乙29盒。\n合计46盒\n合计46盒']) {
    assert.deepEqual(checkOrder(data,answer,first),{answer,used:false},answer)
  }
})
