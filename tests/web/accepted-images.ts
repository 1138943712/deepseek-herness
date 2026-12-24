/** 第六阶段专用。仅在已有第四阶段原件的同一台试点机执行。不接受提交选项，绝不补画。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { buildImage, inputDigest, sha256 } from '../../apps/gateway/image-builder.ts'
import { docker, execute, fingerprint, idle, live, pilotBatch, sql } from '../../scripts/pilot-backup.ts'
import { ImageMode, ImageStage, ImageResult, imageModel, type ImageInput } from '../../packages/contracts/image.ts'

const cases = [
  { slot: 'a', owner: 101, name: 'R01', task: 'bc26518f', digest: '0d8bcae7cb27', output: 'beb8f7088289',
    background: '浅灰背景', size: 1254, bytes: 1453377, instruction: '生成一张白色水杯主图' },
  { slot: 'b', owner: 102, name: 'R02', task: 'ff027f54', digest: '6ba78461181e', output: 'c3d4a4a026cf',
    background: '暖白背景', size: 1248, bytes: 1526736, instruction: '保留杯身颜色和把手形状，换个背景生成一张主图' },
] as const

interface Original {
  owner: number; task: string; event: string; model: string; kind: 10|20
  ref: string|null; refhash: string|null; stage: number; result: number; available: boolean
  fingerprint: string; cleared: boolean; attempt: string; batch: string; digest: string
  refs: unknown; credits: string; unknown_cost: boolean; bytes: number; hash: string
  width: number; height: number; receipts: number; rules: Parameters<typeof buildImage>[1]
}

const query = `
  SELECT json_agg(r ORDER BY r.owner) FROM (
    SELECT t.employee_id AS owner,t.task_id AS task,t.event_key AS event,t.model_id AS model,
      t.input_type_code AS kind,t.reference_asset_id::text AS ref,t.reference_sha256 AS refhash,
      t.stage_code AS stage,t.result_code AS result,t.frozen_at IS NULL AS available,
      t.fingerprint,t.request_text IS NULL AS cleared,a.attempt_id AS attempt,a.batch_id AS batch,
      a.request_digest AS digest,a.memory_refs AS refs,a.usage_data->>'credits' AS credits,
      a.cost IS NULL AS unknown_cost,f.byte_size AS bytes,f.sha256 AS hash,f.width,f.height,
      (SELECT count(*) FROM app.image_evidence e WHERE e.employee_id=t.employee_id
        AND e.attempt_id=a.attempt_id AND e.provider_task_id=a.provider_task_id) AS receipts,
      (SELECT json_agg(json_build_object('memoryId',v.memory_id::text,'versionNo',v.version_no,
        'kindCode',v.kind_code,'topicCode',v.topic_code,'statusCode',v.status_code,'ruleText',v.rule_text,
        'category',v.category,'product',v.product,'platform',v.platform,'shop',v.shop,'purpose',v.purpose))
       FROM app.memory_version v WHERE v.employee_id=t.employee_id AND v.status_code=20 AND v.kind_code=20) AS rules
    FROM app.image_task t LEFT JOIN app.image_attempt a USING(employee_id,task_id)
    LEFT JOIN app.asset f ON (t.employee_id,t.output_asset_id)=(f.employee_id,f.asset_id)
    WHERE t.execution_mode_code=20 AND a.batch_id='${pilotBatch}'
  ) r`

let stage = '运行环境'
function inspect() {
  idle(live)
  const rows: Original[] = JSON.parse(sql(live, query))
  assert.ok(Array.isArray(rows) && rows.length === cases.length)
  const ledgers = []
  for (const [index, sample] of cases.entries()) {
    stage = sample.name + ' 核对入口、原单及限发记录'
    const entry = 'entry-' + sample.slot
    const mode = docker(...live, 'exec', '-T', entry, 'node', '--input-type=module', '-e',
      "import {readPolicy} from './dist/apps/gateway/image-policy.js';console.log(readPolicy().mode)")
    assert.equal(Number(mode), ImageMode.Mock)
    const row = rows[index]
    assert.equal(row.owner, sample.owner)
    assert.ok(row.task.startsWith(sample.task) && row.batch && row.attempt && row.available && row.cleared)
    assert.equal(row.model, imageModel)
    assert.equal(row.stage, ImageStage.Finished)
    assert.equal(row.result, ImageResult.Success)
    assert.equal(row.receipts, 1)
    assert.equal(row.credits, '600')
    assert.equal(row.unknown_cost, true)
    const ledger = docker(...live, 'exec', '-T', entry, 'cat', '/opt/image-ledger/' + sample.name)
    ledgers.push(sha256(ledger))
    const { batch, task, event, attempt, digest, model } = row
    assert.ok(isDeepStrictEqual(JSON.parse(ledger), { batch, name: sample.name, task, event, attempt, request: digest, model }))

    stage = sample.name + ' 复算原输入、请求摘要及本人记忆版本'
    const ref = sample.slot === 'b' ? readFileSync('.local/phase4/reference.png') : undefined
    if (ref) assert.ok(sha256(ref).startsWith('bf2974797db9'))
    assert.equal(row.refhash, ref ? sha256(ref) : null)
    assert.equal(row.ref, ref ? '8412' : null)
    assert.equal(row.kind, ref ? 20 : 10)
    const input: ImageInput = { instruction: sample.instruction, referenceAssetIds: ref ? ['8412'] : [],
      inputTypeCode: row.kind, outputIndex: 1, sessionId: 'offline', sourceMessageId: 'offline' }
    const plan = buildImage(input, row.rules, ref, ref ? { category: '水杯' } : {})
    assert.equal(inputDigest(input, row.refhash), row.fingerprint)
    assert.ok(plan.digest === digest && digest.startsWith(sample.digest))
    assert.ok(plan.refs.length === 1 && plan.refs[0].versionNo === 1 && isDeepStrictEqual(plan.refs, row.refs))
    assert.ok(plan.request.prompt.includes(sample.background) && !plan.request.prompt.includes(cases[1-index].background))

    stage = sample.name + ' 复核本地原件'
    const data = readFileSync('.local/phase4/live-' + sample.slot + '.png')
    assert.ok(sha256(data) === row.hash && row.hash.startsWith(sample.output))
    assert.ok(data.length === sample.bytes && row.bytes === sample.bytes && row.width === sample.size && row.height === sample.size)
  }
  assert.ok(rows[0].batch === rows[1].batch && rows[0].attempt !== rows[1].attempt)
  stage = '核对任务、回执、额度及用量'
  const tables = fingerprint(live)
  return { ledgers, tables: ['image_task','image_attempt','image_evidence','image_quota','asset','memory_version',
    'memory_usage','employee_binding'].map(name => tables[name]) }
}
try {
  assert.equal(process.argv.length, 2)
  const initial = inspect()
  stage = 'Web 双账号预览、下载、参考图和交叉拒绝'
  const evidence = execute(process.execPath, ['tests/web/image-browser.ts', '--recheck-live'])
  const final = inspect()
  assert.ok(isDeepStrictEqual(initial, final))
  process.stdout.write(evidence)
  console.log('通过 · R01、R02 记忆版本、参数摘要、600 积分回执及私有原件一致，核验期间无生图或用量变化')
} catch {
  console.error('未通过 ·', stage, '。保持停发，只查原记录。')
  process.exitCode = 1
}
