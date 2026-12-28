import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { aspectCodes, maxReferences } from '../../packages/contracts/image-options.ts'
import { ImageQuality } from '../../packages/contracts/image-quality.ts'

const sql = readFileSync(new URL('../../db/migrations/011-image-studio.sql', import.meta.url), 'utf8')

function verify(field:string,column:string,entries:[string,number][]) {
  const codes=entries.map(([,code])=>code)
  assert.equal(new Set(codes).size,codes.length)
  assert.ok(sql.includes(column+' smallint NOT NULL DEFAULT 10,'))
  assert.ok(sql.includes('CHECK ('+column+' IN ('+codes.join(',')+'))'))
  const note=sql.split('COMMENT ON COLUMN app.'+field+" IS '")[1]?.split("';")[0]
  assert.ok(note?.includes('默认 10，不能为空'))
  assert.deepEqual(note.match(/\d+=[^，。]+/g),entries.map(([label,code])=>code+'='+label))
}

test('生图比例、参考图数量与成品质检枚举逐码匹配约束和中文注释',()=>{
  verify('image_task.aspect_ratio_code','aspect_ratio_code',Object.entries(aspectCodes))
  assert.equal(aspectCodes['1:1'],10)
  assert.equal(maxReferences,3)
  assert.ok(sql.includes('CHECK (position_no IN (2,3))'))
  verify('image_quality.status_code','status_code',[
    ['待检查',ImageQuality.Pending],['检查中',ImageQuality.Checking],['通过',ImageQuality.Passed],
    ['需留意',ImageQuality.Attention],['未能检查',ImageQuality.Unavailable],
  ])
})
