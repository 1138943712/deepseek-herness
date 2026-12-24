import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { crc32 } from 'node:zlib'
import { Client, type PoolClient } from 'pg'
import sharp from 'sharp'
import { createAssetHandler, type AssetContext } from '../../apps/gateway/assets.ts'
import { type Asset, isAsset, parseAssetRequest, pngLimits } from '../../packages/contracts/assets.ts'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const assets = '/api/v1/assets'
const file = (asset: Asset, use: string) => '/api/v1/files/' + asset.publicId + '/' + use

/** 使用模拟事务和实际临时私有目录。没有数据库连接，RLS 和真实提交由集成检查另验。 */
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'private-assets-')))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  const handle = createAssetHandler(root)
  const observations = {
    audits: Array<unknown[]>(), transactions: 0, rollbacks: 0, failAudit: false, loseCommitResponse: false,
    revoked: false, afterRead: false, replies: 0,
  }
  const employeeAssets = new Map<string, Asset[]>()
  const sessionExpired = new Error('模拟授权失效')
  const ambiguous = new Error('模拟提交结果未知')
  async function call(employeeId: string, path: string, body?: Buffer, headers: Record<string, string> = {}) {
    const req = new IncomingMessage(new Socket())
    req.method = body ? 'POST' : 'GET'
    req.headers = { 'content-type': 'image/png', ...headers }
    if (body) req.push(body)
    req.push(null)
    const res = new ServerResponse(req)
    res.setHeader('Cache-Control', 'no-store')
    let committed = false
    let response = Buffer.alloc(0)
    t.mock.method(res, 'end', (data: Buffer | string) => {
      assert.equal(committed, true, '事务提交前不能返回响应')
      observations.replies++
      response = Buffer.from(data)
      return res
    })
    const context: AssetContext = {
      employeeId, requestId: randomUUID(),
      async transaction<T>(run: (client: PoolClient) => Promise<T>) {
        committed = false
        observations.transactions++
        if (observations.revoked) throw sessionExpired
        const rows = [...(employeeAssets.get(employeeId) ?? [])]
        const audits: unknown[][] = []
        const client = Object.assign(new Client({ user: 'fixture', password: 'unused', database: 'mock' }), {
          release() { throw Error('仅事务包装器能归还连接') },
        })
        t.mock.method(client, 'query', async (sql: string, values: unknown[]) => {
          if (sql.includes('SELECT app.audit(')) {
            assert.equal(values[0], context.requestId)
            assert.equal(values[1], AuditAction.AssetAccess)
            if (observations.failAudit && values[2] === AuditOutcome.Success) throw Error('模拟审计故障')
            audits.push(values.slice(2))
            return { rows: [] }
          }
          assert.equal(values[0], employeeId)
          const [, id, publicId, width, height, byteSize, sha256] = values
          if (sql.includes('INSERT INTO app.asset')) {
            assert.match(sql, /ON CONFLICT \(employee_id, asset_id\) DO NOTHING/u)
            if (rows.some(item => item.assetId === id)) return { rowCount: 0 }
            const asset = { assetId: id, publicId, width, height, byteSize, sha256 }
            assert.ok(isAsset(asset))
            rows.unshift(asset)
            return { rowCount: 1 }
          }
          assert.match(sql, /WHERE employee_id = \$1/u)
          if (sql.includes('json_agg')) {
            assert.equal(sql.match(/WHERE employee_id = \$1/gu)?.length, 2)
            assert.match(sql, /ORDER BY created_at DESC, asset_id DESC LIMIT \$2 OFFSET \$3/u)
            return { rows: [{ total: String(rows.length), list: rows.slice(Number(publicId), Number(id) + Number(publicId)) }] }
          }
          const asset = rows.find(item => (sql.includes('AND public_id = $2') ? item.publicId : item.assetId) === id)
          if (observations.afterRead) observations.revoked = true
          return { rows: asset ? [{ asset }] : [] }
        })
        let result: T
        try {
          result = await run(client)
        } catch (error) {
          observations.rollbacks++
          throw error
        }
        employeeAssets.set(employeeId, rows)
        observations.audits.push(...audits)
        if (observations.loseCommitResponse) throw ambiguous
        committed = true
        return result
      },
    }
    await handle(req, res, new URL(path, 'http://localhost'), context)
    const json = () => {
      const envelope = JSON.parse(response.toString())
      assert.deepEqual(Object.keys(envelope).sort(), ['code', 'data', 'message'])
      assert.equal(typeof envelope.code, 'number')
      assert.ok(typeof envelope.message === 'string' && envelope.message.length > 0)
      if (res.statusCode !== 200) assert.equal(envelope.data, null)
      return envelope
    }
    return { status: res.statusCode, response, headers: res.getHeaders(), json }
  }
  async function upload(employee: string, id: string, bytes: Buffer = png) {
    const result = await call(employee, assets + '/' + id, bytes)
    assert.equal(result.status, 200)
    const { code, data } = result.json()
    assert.equal(code, 200)
    assert.ok(isAsset(data))
    return data
  }
  return { call, upload, root, observations, sessionExpired, ambiguous }
}

test('契约限定本地编号、分页和允许字段，禁止浏览器指定归属与裸路径', () => {
  const parse = (suffix: string) => parseAssetRequest('GET', new URL(assets + suffix, 'http://localhost'))
  assert.deepEqual(parse(''), { kind: 'list', pageNum: 1, pageSize: 20 })
  assert.deepEqual(parse('?pageSize=100&pageNum=2'), { kind: 'list', pageNum: 2, pageSize: 100 })
  assert.deepEqual(parse('/999999999999'), { kind: 'detail', assetId: '999999999999' })
  for (const suffix of ['/0', '/01', '/1111111111111', '/A', '/812?employeeId=102', '?pageSize=101',
    '?pageNum=0', '?pageNum=1&pageNum=2', '?pageSize=', '?pageNum=1.5', '?cursor=2', '?pageNum=9007199254740992']) {
    assert.equal(parse(suffix), undefined)
  }
})

test('A、B 同号素材分别保存，列表仅统计本人，跨账号访问与缺失返回相同结果', async t => {
  const { call, upload, root, observations } = await fixture(t)
  const a = await upload('101', '812')
  const other = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
  const b = await upload('102', '812', other)
  assert.notEqual(a.publicId, b.publicId)
  assert.equal(a.sha256, createHash('sha256').update(png).digest('hex'))
  assert.equal(b.byteSize, other.length)
  assert.deepEqual((await call('101', assets + '/812')).json().data, a)
  assert.deepEqual((await call('102', assets + '/812')).json().data, b)
  const extra = await upload('101', '813')
  assert.deepEqual((await call('101', assets + '?pageSize=1')).json().data,
    { list: [extra], pageNum: 1, pageSize: 1, total: 2 })
  assert.deepEqual((await call('102', assets + '?pageSize=1&pageNum=2')).json().data,
    { list: [], pageNum: 2, pageSize: 1, total: 1 })
  const missing = { code: Reason.NotFound, data: null, message: '找不到该内容' }
  assert.deepEqual((await call('102', assets + '/813')).json(), missing)
  assert.deepEqual((await call('102', assets + '/999')).json(), missing)
  for (const use of ['thumbnail', 'preview', 'download']) {
    const refused = await call('102', file(a, use))
    assert.equal(refused.status, 404)
    assert.deepEqual(refused.json(), missing)
    assert.deepEqual(observations.audits.at(-1), [AuditOutcome.Denied, a.publicId, Reason.NotFound])
    assert.deepEqual((await call('101', file(b, use))).json(), missing)
  }
  const duplicate = await call('101', assets + '/812', other)
  assert.equal(duplicate.status, 409)
  assert.equal(duplicate.json().code, Reason.Conflict)
  assert.equal((await readdir(root)).length, 3)
  assert.deepEqual(await readFile(join(root, a.publicId + '.png')), png)
  assert.equal((await stat(join(root, a.publicId + '.png'))).mode & 0o777, 0o600)
})

test('下载保留原图，缩略和预览实际解码并限制尺寸，读取前后均核对授权', async t => {
  const { call, upload, observations, sessionExpired } = await fixture(t)
  const data = await sharp({ create: { width: 2048, height: 1024, channels: 3, background: 'red' } }).png().toBuffer()
  const a = await upload('101', '812', data)
  const result = await call('101', file(a, 'download'))
  assert.deepEqual(result.response, data)
  assert.equal(result.headers['content-type'], 'image/png')
  assert.equal(result.headers['content-disposition'], 'attachment; filename="asset-812.png"')
  for (const [use, size] of [['thumbnail', 256], ['preview', 1536]] as const) {
    const image = await call('101', file(a, use))
    const { width, height } = await sharp(image.response).metadata()
    assert.deepEqual([width, height], [size, size / 2])
    assert.deepEqual(observations.audits.at(-1), [AuditOutcome.Success, a.publicId, null])
  }
  observations.afterRead = true
  await assert.rejects(call('101', file(a, 'download')), sessionExpired)
  assert.equal(observations.replies, 4)
})

test('拒绝伪 PNG、错误 CRC、压缩内容损坏、截断、拼接、超限和不符的声明长度', async t => {
  const { call, observations, root } = await fixture(t)
  const malformed = Buffer.from(png)
  const idat = malformed.indexOf('IDAT')
  const next = idat + 4 + malformed.readUInt32BE(idat - 4)
  malformed[idat + 4] = 0
  malformed.writeUInt32BE(crc32(malformed.subarray(idat, next)), next)
  const enormous = Buffer.from(png)
  enormous.writeUInt32BE(pngLimits.side + 1, 16)
  enormous.writeUInt32BE(crc32(enormous.subarray(12, 29)), 29)
  const badCrc = Buffer.from(png)
  badCrc[badCrc.length - 1] ^= 1
  for (const bytes of [Buffer.from('invalid'), png.subarray(0, -1), Buffer.concat([png, png]),
    malformed, badCrc, enormous, Buffer.alloc(pngLimits.bytes + 1)]) {
    const result = await call('101', assets + '/812', bytes)
    assert.equal(result.status, 400)
    assert.equal(result.json().code, Reason.InvalidAsset)
    assert.deepEqual(observations.audits.at(-1), [AuditOutcome.Denied, '812', Reason.InvalidAsset])
  }
  const invalidHeaders: Record<string, string>[] = [
    { 'content-type': 'text/html' }, { 'content-length': '9999999' },
    { 'content-length': '7' }, { 'content-encoding': 'gzip' },
  ]
  for (const headers of invalidHeaders) {
    assert.equal((await call('101', assets + '/812', png, headers)).json().code, Reason.InvalidAsset)
  }
  assert.equal((await call('101', assets + '?employeeId=102')).json().code, Reason.InvalidField)
  assert.deepEqual(await readdir(root), [])
})

test('原文件内容被替换或改为符号链接时拒绝读取，不交付字节和内部路径', async t => {
  const { call, upload, root, observations } = await fixture(t)
  const a = await upload('101', '812')
  const b = await upload('101', '813')
  const path = join(root, a.publicId + '.png')
  await writeFile(path, Buffer.alloc(png.length))
  assert.equal((await call('101', file(a, 'download'))).status, 503)
  await unlink(path)
  await symlink(join(root, b.publicId + '.png'), path)
  const failed = await call('101', file(a, 'preview'))
  assert.equal(failed.status, 503)
  assert.equal(failed.json().code, Reason.Unavailable)
  assert.equal(failed.response.includes(root), false)
  assert.deepEqual(observations.audits.at(-1), [AuditOutcome.Error, a.publicId, Reason.Unavailable])
})

test('成功审计失败时撤回文件，另开事务记异常。提交回执未知时保留已登记原图', async t => {
  const { call, root, observations, ambiguous } = await fixture(t)
  observations.failAudit = true
  const failed = await call('101', assets + '/812', png)
  assert.equal(failed.status, 503)
  assert.equal(observations.transactions, 2)
  assert.equal(observations.rollbacks, 1)
  assert.deepEqual(observations.audits, [[AuditOutcome.Error, '812', Reason.Unavailable]])
  assert.deepEqual(await readdir(root), [])
  observations.failAudit = false
  observations.loseCommitResponse = true
  await assert.rejects(call('101', assets + '/812', png), ambiguous)
  assert.equal(observations.replies, 1)
  observations.loseCommitResponse = false
  const { data } = (await call('101', assets + '/812')).json()
  assert.ok(isAsset(data))
  assert.deepEqual((await call('101', file(data, 'download'))).response, png)
})
