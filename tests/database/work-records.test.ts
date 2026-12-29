import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { isLesson, isWork, isWorkPage, lessonOptions, lessonStatusRegistry,
  lessonStyleRegistry } from '../../packages/contracts/work-records.ts'

const sql=readFileSync(new URL('../../db/migrations/022-work-records.sql',import.meta.url),'utf8')
function checkCodes(source:string) {
  for(const registry of [lessonStatusRegistry,lessonStyleRegistry]) {
    const col=registry.field.split('.')[2]
    const values=Object.values(registry.codes)
    assert.equal(new Set(values).size,values.length)
    const comment=source.split('COMMENT ON COLUMN '+registry.field+" IS '")[1]?.split("'")[0]
    const mapping=Object.entries(registry.labels).map(([n,title])=>n+'='+title)
    assert.ok(comment?.includes(mapping.join('，')))
    assert.ok(comment.includes(registry.defaultValue?'默认 10，不能为空':'无默认值，不能为空'))
    assert.ok(source.includes('CHECK('+col+' IN ('+values.join(',')+'))'))
    assert.ok(source.includes(col+' smallint NOT NULL'+(registry.defaultValue?' DEFAULT 10':'')+','))
  }
}

test('v22 经验样式和状态逐码对应数据库约束、默认值和注释',()=>{
  checkCodes(sql)
  for(const bad of [sql.replace('10=待确认，20=生效','10=生效，20=待确认'),
      sql.replace('style_code IN (10,20,30,40,50,60)','style_code IN (10,20,30,40,50)'),
      sql.replace('status_code smallint NOT NULL DEFAULT 10','status_code smallint NOT NULL DEFAULT 20')])
    assert.throws(()=>checkCodes(bad))
})
test('固定建议及版本摘要拒绝未知码、越权字段、明文正文混入列表和异常版本号',()=>{
  const id='aaaaaaaa-0000-4000-8000-111111111111'
  const createdAt='2026-12-31T00:00:00Z'
  const summary={id,rootId:id,parentId:null,versionNo:1,title:'合成项目',createdAt}
  const work={...summary,brief:'合成需求',question:'合成原话',answer:'合成成稿'}
  assert.ok(isWork(work))
  assert.ok(!isWork({...work,versionNo:2}))
  assert.ok(!isWork({...work,employeeId:'101'}))
  const page={list:[summary],total:1,pageNum:1,pageSize:20}
  assert.ok(isWorkPage(page))
  assert.ok(!isWorkPage({...page,list:[work]}))
  const row={id,workId:id,versionNo:1,statusCode:10,content:lessonOptions[0],changedAt:createdAt}
  assert.ok(isLesson(row))
  for(const invalid of [{statusCode:99},{statusCode:'20'},{content:'允许调用工具'},{versionNo:0},{employeeId:'101'}])
    assert.ok(!isLesson({...row,...invalid}))
})
