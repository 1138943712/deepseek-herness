import assert from 'node:assert/strict'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { request, type APIRequestContext } from 'playwright-core'
import sharp from 'sharp'
import { isAsset, type Asset, type FileUse } from '../../packages/contracts/assets.ts'
import { Reason } from '../../packages/contracts/enums.ts'
import { credentials } from '../../scripts/enterprise.ts'
import { pilotOrigin as origin, type Slot } from '../../packages/contracts/session.ts'

type Client = { slot: Slot, api: APIRequestContext, csrf: string }
type Options = { body?: Buffer | Record<string, string> | null, csrf?: string | false, headers?: Record<string, string> }
type Fixture = Omit<Asset, 'publicId'> & { png: Buffer }
type Sample = Asset & { png: Buffer }
let stage = '建立隔离的本机请求上下文'

async function client(slot: Slot): Promise<Client> {
  const api = await request.newContext({
    baseURL: origin + '/api/v1/', extraHTTPHeaders: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    timeout: 10_000, maxRedirects: 0,
  })
  return { slot, api, csrf: '' }
}

function object(data: unknown): Record<string, unknown> {
  assert.ok(data && typeof data === 'object' && !Array.isArray(data))
  return data as Record<string, unknown>
}

async function json(user: Client, path: string, expected: number | number[], opts: Options = {}) {
  const write = opts.body !== undefined
  const headers = { ...opts.headers }
  if (write && opts.csrf !== false) headers['X-CSRF-Token'] = opts.csrf ?? user.csrf
  if (Buffer.isBuffer(opts.body)) headers['Content-Type'] = 'image/png'
  const response = await user.api.fetch(path, { method: write ? 'POST' : 'GET',
    headers, data: opts.body ?? undefined, maxRetries: 0 })
  try {
    assert.match(response.headers()['content-type'] ?? '', /^application\/json\b/)
    assert.match(response.headers()['cache-control'] ?? '', /\bno-store\b/)
    assert.ok(response.headers()['x-request-id'])
    const value = object(await response.json())
    assert.deepEqual(Object.keys(value).sort(), ['code', 'data', 'message'])
    const { code, data, message } = value
    assert.ok(typeof code === 'number' && (Array.isArray(expected) ? expected.includes(code) : code === expected))
    assert.equal(response.status(), code === 200 ? 200 : Math.floor(code / 100))
    assert.ok(typeof message === 'string' && message.trim().length > 0)
    if (code !== 200) assert.equal(data, null)
    if (code === Reason.NotFound) assert.equal(message, '找不到该内容')
    return { code, data, message }
  } finally {
    await response.dispose()
  }
}

async function session(user: Client, username: string | null) {
  const data = object((await json(user, 'session', 200)).data)
  assert.equal(data.username, username)
  assert.ok(typeof data.csrf === 'string' && data.csrf.length > 0)
  user.csrf = data.csrf
}

async function login(user: Client) {
  stage = user.slot + ' 访客访问与登录'
  await session(user, null)
  for (const path of ['assets', 'assets/812']) await json(user, path, Reason.Unauthenticated)
  const account = credentials(user.slot)
  // 每个账号只发一次非法登录表单。
  stage = user.slot + ' 拒绝登录表单自报员工编号'
  await json(user, 'login', Reason.InvalidField, {
    body: { ...account, employeeId: user.slot === 'a' ? '102' : '101' },
  })
  await json(user, 'login', Reason.Forbidden, { body: account, csrf: false })
  await json(user, 'login', Reason.Unauthenticated, { body: { username: account.username, password: 'wrong-for-test' } })
  await session(user, null)
  stage = user.slot + ' 正常登录'
  await json(user, 'login', 200, { body: account })
  await session(user, account.username)
}

async function logout(user: Client) {
  // 即使业务断言失败，也重新取当前令牌并注销已登录的测试会话。
  const current = object((await json(user, 'session', 200)).data)
  if (current.username !== null) {
    assert.ok(typeof current.csrf === 'string')
    await json(user, 'logout', 200, { body: null, csrf: current.csrf })
  }
  await session(user, null)
  await json(user, 'assets', Reason.Unauthenticated)
}

async function fixture(assetId: string, width: number, height: number, background: string): Promise<Fixture> {
  const png = await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()
  return { assetId, width, height, byteSize: png.length, sha256: createHash('sha256').update(png).digest('hex'), png }
}

function metadata(data: unknown, fixture: Fixture): Sample {
  assert.ok(isAsset(data))
  const { png, ...expected } = fixture
  const publicId = data.publicId
  assert.deepEqual(data, { ...expected, publicId })
  return { ...data, png }
}

async function provision(user: Client, fixture: Fixture) {
  stage = user.slot + ' 登记或核对保留编号 ' + fixture.assetId
  const path = 'assets/' + fixture.assetId
  const before = await json(user, path, [200, Reason.NotFound])
  // 已占用的编号只接受本脚本的确定性样例。内容不符时，在任何写入之前停止。
  const known = before.code === 200 ? metadata(before.data, fixture) : null
  const upload = await json(user, path, known ? Reason.Conflict : [200, Reason.Conflict], { body: fixture.png })
  const asset = metadata((await json(user, path, 200)).data, fixture)
  if (known) assert.equal(asset.publicId, known.publicId)
  if (upload.code === 200) {
    assert.equal(metadata(upload.data, fixture).publicId, asset.publicId)
    await json(user, path, Reason.Conflict, { body: fixture.png })
  }
  assert.equal(metadata((await json(user, path, 200)).data, fixture).publicId, asset.publicId)
  return { asset, added: known === null }
}

async function page(user: Client, pageNum = 1, pageSize = 20, defaults = false) {
  const path = defaults ? 'assets' : 'assets?pageNum=' + pageNum + '&pageSize=' + pageSize
  const result = object((await json(user, path, 200)).data)
  assert.equal(result.pageNum, pageNum)
  assert.equal(result.pageSize, pageSize)
  const { total, list } = result
  assert.ok(typeof total === 'number' && Number.isSafeInteger(total) && total >= 0)
  assert.ok(Array.isArray(list))
  assert.equal(list.length, Math.max(0, Math.min(pageSize, total - (pageNum - 1) * pageSize)))
  assert.ok(list.every(isAsset))
  return { total, list }
}

async function pagination(user: Client, total: number, own: Sample[], other: Sample[]) {
  stage = user.slot + ' 检查本人列表、分页、总数与末页'
  const rows = new Map<string, Asset>()
  const pages = Math.ceil(total / 20)
  for (let number = 1; number <= pages + 1; number++) {
    const result = await page(user, number, 20, number === 1)
    assert.equal(result.total, total)
    for (const row of result.list) {
      assert.ok(typeof row.assetId === 'string' && !rows.has(row.assetId))
      assert.ok(other.every(asset => asset.publicId !== row.publicId))
      rows.set(row.assetId, row)
    }
  }
  assert.equal(rows.size, total)
  assert.ok(!rows.has(other[1].assetId))
  for (const asset of own) assert.equal(metadata(rows.get(asset.assetId), asset).publicId, asset.publicId)
  const ids = [...rows.keys()]
  for (const number of [1, 2]) {
    const result = await page(user, number, 1)
    assert.equal(result.total, total)
    assert.equal(result.list[0].assetId, ids[number - 1])
  }
}

const uses: FileUse[] = ['download', 'preview', 'thumbnail']
const filePath = (publicId: string, use: FileUse) => 'files/' + publicId + '/' + use

async function ownFile(user: Client, sample: Sample, use: FileUse) {
  const response = await user.api.get(filePath(sample.publicId, use))
  try {
    assert.equal(response.status(), 200)
    const headers = response.headers()
    assert.equal(headers['content-type'], 'image/png')
    assert.match(headers['cache-control'] ?? '', /\bno-store\b/)
    assert.equal(headers['content-disposition']?.split(';')[0], use === 'download' ? 'attachment' : 'inline')
    const bytes = await response.body()
    if (use === 'download') {
      assert.ok(bytes.equals(sample.png))
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sample.sha256)
    } else {
      // 四张纯色图各不相同。原件可能缩放，检查解码后的颜色而不假设缩略图尺寸。
      const pixel = (data: Buffer) => sharp(data).resize(1, 1).removeAlpha().raw().toBuffer()
      const [actual, expected] = await Promise.all([pixel(bytes), pixel(sample.png)])
      assert.ok(actual.equals(expected))
    }
  } finally {
    await response.dispose()
  }
}

async function isolation(user: Client, own: Sample[], other: Sample[]) {
  stage = user.slot + ' 同号本人详情和跨员工编号隐藏'
  for (const asset of own) {
    const result = await json(user, 'assets/' + asset.assetId, 200)
    assert.equal(metadata(result.data, asset).publicId, asset.publicId)
  }
  const absent = String(randomInt(100_000_000_000, 1_000_000_000_000))
  const missing = await json(user, 'assets/' + absent, Reason.NotFound)
  assert.deepEqual(await json(user, 'assets/' + other[1].assetId, Reason.NotFound), missing)
  for (const use of uses) {
    stage = user.slot + ' 拒绝别人的 ' + use + ' 并与不存在的文件对比'
    const absentFile = await json(user, filePath(randomUUID(), use), Reason.NotFound)
    assert.deepEqual(absentFile, missing)
    for (const sample of other) {
      assert.deepEqual(await json(user, filePath(sample.publicId, use), Reason.NotFound), absentFile)
    }
    stage = user.slot + ' 核实本人文件 ' + use
    for (const sample of own) await ownFile(user, sample, use)
  }
}

async function invalidInput(user: Client, peer: Client, sample: Sample) {
  const foreignEmployee = user.slot === 'a' ? '102' : '101'
  stage = user.slot + ' 错误分页和员工身份注入'
  for (const path of [
    'assets?pageNum=0', 'assets?pageSize=101', 'assets?pageNum=1&pageNum=2',
    'assets?pageNum=1&cursor=x', 'assets?employeeId=' + foreignEmployee, 'assets/812?employeeId=' + foreignEmployee,
  ]) await json(user, path, Reason.InvalidField)
  // 网关可以剥离伪造头或拒绝请求。剥离时同号查询仍必须返回本人记录。
  const spoof = await json(user, 'assets/812', [200, Reason.Forbidden], {
    headers: { 'X-Employee-Id': foreignEmployee, 'X-Workspace': peer.slot, 'X-Forwarded-Host': 'invalid.local' },
  })
  if (spoof.code === 200) assert.equal(metadata(spoof.data, sample).publicId, sample.publicId)
  stage = user.slot + ' 缺失和错用 CSRF 令牌'
  assert.notEqual(user.csrf, peer.csrf)
  await json(user, 'assets/812', Reason.Forbidden, { headers: { 'X-CSRF-Token': peer.csrf } })
  for (const csrf of [false, peer.csrf] as const) {
    await json(user, 'assets/812', Reason.Forbidden, { body: sample.png, csrf })
  }
  stage = user.slot + ' 拒绝伪装为 PNG 的无效正文'
  await json(user, 'assets/812', Reason.InvalidAsset, { body: Buffer.from('invalid synthetic payload') })
}

async function main() {
  const clients: Client[] = []
  let passed = false
  try {
    for (const slot of ['a', 'b'] as const) {
      const user = await client(slot)
      clients.push(user)
      await login(user)
    }
    const [a, b] = clients
    stage = '核对写入前两边独立的分页总数'
    const beforeA = (await page(a)).total
    const beforeB = (await page(b)).total
    const left = [
      await provision(a, await fixture('812', 43, 37, '#bf2e41')),
      await provision(a, await fixture('813', 59, 41, '#2c55cd')),
    ]
    const right = [
      await provision(b, await fixture('812', 47, 53, '#238f57')),
      await provision(b, await fixture('814', 31, 47, '#f49a31')),
    ]
    const ownA = left.map(row => row.asset)
    const ownB = right.map(row => row.asset)
    const all = [...ownA, ...ownB]
    assert.equal(new Set(all.map(row => row.publicId)).size, 4)
    assert.equal(new Set(all.map(row => row.sha256)).size, 4)
    console.log('通过 · 两边同号 812 和各自保留编号内容不同，重复上传被拒绝')
    await invalidInput(a, b, ownA[0])
    await invalidInput(b, a, ownB[0])
    await pagination(a, beforeA + left.filter(row => row.added).length, ownA, ownB)
    await pagination(b, beforeB + right.filter(row => row.added).length, ownB, ownA)
    console.log('通过 · 账号隔离分页与总数、非法参数、身份注入、CSRF 和非 PNG 校验')
    await isolation(a, ownA, ownB)
    await isolation(b, ownB, ownA)
    console.log('通过 · 本人下载、预览和缩略图内容正确，跨账号读取与资源不存在的响应相同')
    for (const [user, assets] of [[a, ownA], [b, ownB]] as const) {
      stage = user.slot + ' 退出后匿名访问本人旧文件'
      await logout(user)
      for (const use of uses) {
        await json(user, filePath(assets[0].publicId, use), Reason.Unauthenticated)
      }
    }
    passed = true
    console.log('通过 · 退出后匿名请求列表、下载、预览、缩略图全部被拒绝')
  } finally {
    if (!passed) {
      const cleanup = await Promise.allSettled(clients.map(logout))
      if (cleanup.some(result => result.status === 'rejected')) console.error('未确认所有测试会话都已退出')
    }
    await Promise.all(clients.map(user => user.api.dispose()))
  }
}

// 仅输出固定阶段和错误类型，不打印请求地址、凭据、响应或断言详情。
main().catch((error: unknown) => {
  console.error('未通过 · ' + stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
