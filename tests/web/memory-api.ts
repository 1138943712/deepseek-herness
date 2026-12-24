import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request, type APIRequestContext } from 'playwright-core'
import { Reason } from '../../packages/contracts/enums.ts'
import { fields, isMemory, type Input, type Memory } from '../../packages/contracts/memory.ts'
import { MemoryKind, MemoryStatus, MemoryTopic } from '../../packages/contracts/memory-codes.ts'
import { credentials } from '../../scripts/enterprise.ts'

const origins = { a: 'http://127.0.0.1:18681', b: 'http://localhost:18682' }
type Slot = keyof typeof origins
interface User { slot: Slot; api: APIRequestContext; csrf: string }
interface Trial {
  user: User
  original: Memory[]
  input: Input
  background: Memory
  props: Memory
}
let stage = '创建独立的本机请求上下文'

async function client(slot: Slot): Promise<User> {
  const origin = origins[slot]
  const api = await request.newContext({
    baseURL: origin + '/api/v1/', extraHTTPHeaders: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    timeout: 10_000, maxRedirects: 0,
  })
  return { slot, api, csrf: '' }
}

async function call(user: User, path: string, method = 'GET', data?: object, expected = 200, csrf = true) {
  const headers: Record<string, string> = {}
  if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = user.csrf
  const response = await user.api.fetch(path, { method, data, headers, maxRetries: 0 })
  try {
    assert.equal(response.status(), expected === 200 ? 200 : Math.floor(expected / 100))
    assert.match(response.headers()['content-type'] ?? '', /^application\/json\b/)
    assert.match(response.headers()['cache-control'] ?? '', /\bno-store\b/)
    assert.ok(response.headers()['x-request-id'])
    const envelope: unknown = await response.json()
    assert.ok(fields(envelope, ['code', 'data', 'message']))
    assert.equal(envelope.code, expected)
    assert.ok(typeof envelope.message === 'string' && envelope.message.trim())
    if (expected !== 200) assert.equal(envelope.data, null)
    if (expected === Reason.NotFound) assert.equal(envelope.message, '找不到该内容')
    return envelope.data
  } finally {
    await response.dispose()
  }
}

async function session(user: User) {
  const info = await call(user, 'session')
  assert.ok(fields(info, ['csrf', 'username']))
  assert.ok(typeof info.csrf === 'string' && info.csrf)
  user.csrf = info.csrf
  return info.username
}

async function login(user: User) {
  stage = user.slot + ' 访客隔离和正常登录'
  assert.equal(await session(user), null)
  await call(user, 'memories', 'GET', undefined, Reason.Unauthenticated)
  const account = credentials(user.slot)
  await call(user, 'login', 'POST', account)
  assert.equal(await session(user), account.username)
}

async function logout(user: User) {
  try {
    if (await session(user) !== null) await call(user, 'logout', 'POST')
    assert.equal(await session(user), null)
    await call(user, 'memories', 'GET', undefined, Reason.Unauthenticated)
  } finally {
    await user.api.dispose()
  }
}

const key = (item: Memory) => item.memoryId + '/' + item.versionNo
const path = (item: Memory) => 'memories/' + item.memoryId
const employee = (user: User) => user.slot === 'a' ? '102' : '101'

async function page(user: User, pageNum: number, pageSize: number, kindCode?: number) {
  const query = '?pageNum=' + pageNum + '&pageSize=' + pageSize + (kindCode ? '&kindCode=' + kindCode : '')
  const result = await call(user, 'memories' + query)
  assert.ok(fields(result, ['pageNum', 'pageSize', 'total', 'list']))
  assert.equal(result.pageNum, pageNum)
  assert.equal(result.pageSize, pageSize)
  const { total, list } = result
  assert.ok(typeof total === 'number' && Number.isSafeInteger(total) && total >= 0)
  assert.ok(Array.isArray(list) && list.every(isMemory))
  assert.equal(list.length, Math.max(0, Math.min(pageSize, total - (pageNum - 1) * pageSize)))
  return { total, list }
}

// 同一记忆可能同时返回待观察版和生效版，分页去重以编号和版本组成的二元组为准。
async function collect(user: User, kindCode?: number) {
  const first = await page(user, 1, 20, kindCode)
  const rows: Memory[] = [...first.list]
  for (let number = 2; number <= Math.ceil(first.total / 20); number++) {
    const next = await page(user, number, 20, kindCode)
    assert.equal(next.total, first.total)
    rows.push(...next.list)
  }
  assert.equal(new Set(rows.map(key)).size, first.total)
  return rows
}

async function pagination(user: User) {
  stage = user.slot + ' 分页、类型筛选与本人总数'
  const all = await collect(user)
  const personal = await collect(user, MemoryKind.Personal)
  const images = await collect(user, MemoryKind.Image)
  assert.ok(personal.every(item => item.kindCode === MemoryKind.Personal))
  assert.ok(images.every(item => item.kindCode === MemoryKind.Image || item.kindCode === MemoryKind.Warning))
  assert.deepEqual([...personal, ...images].map(key).sort(), all.map(key).sort())
  for (const number of [1, 2, all.length + 1]) {
    const one = await page(user, number, 1)
    assert.equal(one.total, all.length)
    assert.deepEqual(one.list, all.slice(number - 1, number))
  }
  return all
}

async function submit(user: User, input: Input, saved: number) {
  const result = await call(user, 'memories', 'POST', input)
  assert.ok(fields(result, ['saved']))
  assert.equal(result.saved, saved)
}

async function detail(user: User, item: Memory) {
  const result = await call(user, path(item))
  assert.ok(isMemory(result))
  assert.equal(result.memoryId, item.memoryId)
  return result
}

async function create(user: User, original: Memory[], input: Input, shop: string, color: string): Promise<Trial> {
  stage = user.slot + ' 非法筛选、身份注入与缺失 CSRF'
  const employeeId = employee(user)
  for (const query of ['pageNum=0', 'pageSize=101', 'kindCode=99', 'employeeId=' + employeeId]) {
    await call(user, 'memories?' + query, 'GET', undefined, Reason.InvalidField)
  }
  await call(user, 'memories', 'POST', { ...input, employeeId }, Reason.InvalidField)
  await call(user, 'memories', 'POST', input, Reason.Forbidden, false)
  stage = user.slot + ' 本人原话保存两项独立偏好'
  await submit(user, input, 2)
  const after = await pagination(user)
  stage = user.slot + ' 核对两个新编号、版本与适用范围'
  const oldIds = new Set(original.map(item => item.memoryId))
  const added = after.filter(item => !oldIds.has(item.memoryId))
  assert.equal(after.length, original.length + 2)
  assert.equal(added.length, 2)
  for (const item of added) {
    assert.equal(item.kindCode, MemoryKind.Image)
    assert.equal(item.statusCode, MemoryStatus.Active)
    assert.equal(item.category, '水杯')
    assert.equal(item.platform, '拼多多')
    assert.equal(item.purpose, '场景图')
    assert.equal(item.shop, shop)
    assert.equal(item.product, '')
    assert.equal(item.versionNo, 1)
    assert.deepEqual(await detail(user, item), item)
  }
  const background = added.find(item => item.topicCode === MemoryTopic.Background && item.ruleText === color + '背景')
  const props = added.find(item => item.topicCode === MemoryTopic.Props && item.ruleText === '不放道具')
  assert.ok(background && props && background.memoryId !== props.memoryId)
  stage = user.slot + ' 原事件重放不新增或累计支持'
  await submit(user, input, 0)
  assert.deepEqual(await collect(user), after)
  return { user, original, input, background, props }
}

async function exchange(actor: Trial, owner: Trial) {
  const user = actor.user
  stage = user.slot + ' 交叉读、改、停用与删除全部隐藏'
  const rows = await collect(user)
  for (const item of [owner.background, owner.props]) {
    assert.ok(!rows.some(row => row.memoryId === item.memoryId))
    const ref = { versionNo: item.versionNo }
    const route = path(item)
    await call(user, route, 'GET', undefined, Reason.NotFound)
    await call(user, route, 'PATCH', { ...ref, ruleText: item === owner.background ? '纯色背景' : '少量道具' }, Reason.NotFound)
    await call(user, route, 'PATCH', { ...ref, statusCode: MemoryStatus.Disabled }, Reason.NotFound)
    await call(user, route, 'DELETE', ref, Reason.NotFound)
    assert.deepEqual(await detail(owner.user, item), item)
  }
}

async function change(user: User, item: Memory, fields: { ruleText: string } | { statusCode: number }) {
  const data = await call(user, path(item), 'PATCH', { versionNo: item.versionNo, ...fields })
  assert.ok(isMemory(data))
  assert.equal(data.memoryId, item.memoryId)
  assert.equal(data.topicCode, item.topicCode)
  assert.equal(data.platform, item.platform)
  assert.equal(data.shop, item.shop)
  assert.equal(data.purpose, item.purpose)
  assert.equal(data.statusCode, 'statusCode' in fields ? fields.statusCode : MemoryStatus.Active)
  assert.equal(data.ruleText, 'ruleText' in fields ? fields.ruleText : item.ruleText)
  assert.deepEqual(await detail(user, item), data)
  return data
}

async function remove(user: User, item: Memory) {
  // 只清理本次创建且未被其他操作改动的版本，绝不按场景批量删除。
  assert.deepEqual(await detail(user, item), item)
  assert.equal(await call(user, path(item), 'DELETE', { versionNo: item.versionNo }), null)
  await call(user, path(item), 'GET', undefined, Reason.NotFound)
}

async function lifecycle({ user, original, input, background, props }: Trial) {
  stage = user.slot + ' 拒绝员工号注入、错误状态和无 CSRF 修改'
  const route = path(background)
  const ref = { versionNo: background.versionNo }
  const disable = { ...ref, statusCode: MemoryStatus.Disabled }
  await call(user, route, 'PATCH', { ...disable, employeeId: employee(user) }, Reason.InvalidField)
  await call(user, route, 'DELETE', { ...ref, employeeId: employee(user) }, Reason.InvalidField)
  await call(user, route, 'PATCH', { ...ref, statusCode: String(MemoryStatus.Disabled) }, Reason.InvalidField)
  await call(user, route, 'PATCH', disable, Reason.Forbidden, false)
  await call(user, route, 'DELETE', ref, Reason.Forbidden, false)
  assert.deepEqual(await detail(user, background), background)
  stage = user.slot + ' 修改生效并拒绝旧版本的编辑、停用和删除'
  const edited = await change(user, background, { ruleText: '纯色背景' })
  assert.ok(edited.versionNo > background.versionNo)
  await call(user, route, 'PATCH', { ...ref, ruleText: background.ruleText }, Reason.StaleVersion)
  await call(user, route, 'PATCH', disable, Reason.StaleVersion)
  await call(user, route, 'DELETE', ref, Reason.StaleVersion)
  assert.deepEqual(await detail(user, edited), edited)
  stage = user.slot + ' 停用、重新启用并删除本次全部背景版本'
  const stopped = await change(user, edited, { statusCode: MemoryStatus.Disabled })
  const enabled = await change(user, stopped, { statusCode: MemoryStatus.Active })
  await remove(user, enabled)
  stage = user.slot + ' 删除同一事件中的一项后重放，另一项仍生效'
  await submit(user, input, 0)
  await call(user, route, 'GET', undefined, Reason.NotFound)
  assert.deepEqual(await detail(user, props), props)
  const remaining = await collect(user)
  assert.equal(remaining.length, original.length + 1)
  assert.ok(!remaining.some(item => item.memoryId === background.memoryId))
  stage = user.slot + ' 删除本轮剩余样例并核对原始个人列表'
  await remove(user, props)
  await submit(user, input, 0)
  assert.deepEqual(await collect(user), original)
}

async function main() {
  const users: User[] = []
  try {
    for (const slot of ['a', 'b'] as const) {
      const user = await client(slot)
      users.push(user)
      await login(user)
    }
    const [a, b] = users
    stage = '选择两个账号都未使用的水杯场景图范围'
    const first = await collect(a)
    const second = await collect(b)
    const shop = '店铺T' + randomUUID().slice(0, 5).toUpperCase()
    assert.ok(![...first, ...second].some(item => item.shop === shop))
    // 刻意共用两个随机事件维度，验证相同编号在不同员工间仍独立去重。
    const ids = { eventId: randomUUID(), sessionId: randomUUID() }
    const sample = (color: string) => ({ ...ids, text: '以后拼多多' + shop + '水杯场景图用' + color + '背景，不放道具' })
    const left = await create(a, first, sample('暖白'), shop, '暖白')
    const right = await create(b, second, sample('浅灰'), shop, '浅灰')
    console.log('通过 · 双账号分别保存两项偏好，分页、筛选与同一事件去重符合预期')
    await exchange(left, right)
    await exchange(right, left)
    console.log('通过 · 交叉访问记忆编号无法读、改、停用或删除，本人记录保持不变')
    await lifecycle(left)
    await lifecycle(right)
    console.log('通过 · 版本冲突、停用、重新启用、单项删除与重放均通过，两边原列表保持不变')
  } finally {
    const results = await Promise.allSettled(users.map(logout))
    if (results.some(result => result.status === 'rejected')) {
      console.error('未确认所有测试会话都已退出')
      process.exitCode = 1
    }
  }
}

// 断言错误可能携带个人内容，输出只包含固定阶段和异常类型。
main().catch((error: unknown) => {
  console.error('未通过 · ' + stage, error instanceof Error ? error.name : '未知错误')
  process.exitCode = 1
})
