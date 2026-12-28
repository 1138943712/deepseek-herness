import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTask } from '../../apps/gateway/task-context.ts'
import { aggregate, taskOptions } from '../../apps/gateway/task-data-rows.ts'

test('编码中自带的数字不作为数量，也不从上一轮借数量',()=>{
  for(const text of ['商品编码：PJ-1234，PJ-2222','货号8001，货号8002','A001，B002',
    '型号:8001，型号:8002','SKU 8001，SKU 8002','PJ-1234，乙8盒，合计']) {
    const result=parseTask(['甲6盒',text])
    assert.ok(result?.clarify,text)
    assert.deepEqual(result.input.rows,[],text)
  }
})

test('显式数量与编码分别保留，含货号的两项合计 18 盒',()=>{
  for(const text of ['PJ-1234 10盒，PJ-2222 8盒','PJ-1234:10盒，PJ-2222=8盒',
    '名称,数量\nPJ-1234,10盒\nPJ-2222,8盒']) {
    const result=parseTask([text])
    assert.ok(result && !result.clarify)
    assert.deepEqual(result.input.rows,[{label:'PJ-1234',quantity:'10',unit:'盒'},{label:'PJ-2222',quantity:'8',unit:'盒'}])
    assert.deepEqual(aggregate(result.input.rows,taskOptions('')).totals,[{unit:'盒',quantity:'18',count:2}])
  }
})
