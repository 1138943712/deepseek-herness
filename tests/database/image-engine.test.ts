import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ImageEngine, imageEngineRegistry } from '../../packages/contracts/image-engine.ts'

test('本地与服务商的执行方式有稳定整数、中文注释和兼容旧订单的默认值',()=>{
  const sql=readFileSync(new URL('../../db/migrations/012-image-engine.sql',import.meta.url),'utf8')
  const field=imageEngineRegistry.engineCode
  assert.deepEqual(ImageEngine,{Provider:10,Local:20})
  assert.equal(field.defaultValue,ImageEngine.Provider)
  assert.ok(sql.includes('engine_code smallint NOT NULL DEFAULT '+field.defaultValue+','))
  assert.ok(sql.includes('CHECK (engine_code IN ('+Object.values(ImageEngine).join(',')+'))'))
  const note=sql.split('COMMENT ON COLUMN '+field.field+" IS '")[1]?.split("';")[0]
  assert.ok(note?.includes('默认 10，不能为空'))
  assert.deepEqual(note.match(/\d+=[^，。]+/g),Object.entries(field.labels).map(([code,name])=>code+'='+name))
})
