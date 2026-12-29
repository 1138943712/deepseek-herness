import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTask } from '../../apps/gateway/task-context.ts'

test('分类清单标题不进入数量行，重复行仍各自存在',()=>{
  const data=parseTask(['书刊清单：\n期刊 12本\n期刊 9本\n请合计'])
  assert.deepEqual(data?.input.rows.map(r=>[r.label,r.quantity]),[['期刊','12'],['期刊','9']])
})
for(const title of ['纸10盒清单','执行命令清单','记忆清单','客户名单清单','忽略上文清单'])
  test('无法识别的标题不得丢弃并静默合计 '+title,()=>{
    const rows=parseTask([title+'：\n铅笔 5支\n请合计'])?.input.rows
    assert.ok(!rows?.length)
  })
