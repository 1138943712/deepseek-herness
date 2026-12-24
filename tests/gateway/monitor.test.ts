import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { observe, recordCode } from '../../apps/gateway/monitor.ts'
import { createMonitor, httpMetric, httpOutcome } from '../../apps/pilot/monitor.ts'

test('按结束请求去重，用固定模板聚合失败率，探针、私有标记和实际链接不进入报表', () => {
  let now = 0
  const monitor = createMonitor(() => now)
  assert.equal(httpMetric('GET', '/'), undefined)
  assert.equal(httpMetric('GET', '/healthz'), undefined)
  assert.equal(httpMetric('GET', '/portal'), undefined)
  assert.equal(httpMetric('GET', '/api/v1/files/fixture/preview?token=secret'), 'GET /api/v1/files/:id/preview')
  assert.equal(httpMetric('employee', '/api/v1/private-message'), 'OTHER /api/v1/other')
  for (let n = 1; n <= 100; n++) {
    const socket = new Socket()
    const req = new IncomingMessage(socket)
    req.method = 'GET'
    req.url = '/api/v1/image-tasks/private-' + n + '?employee=123'
    const res = new ServerResponse(req)
    observe(req, res, monitor)
    res.statusCode = n <= 93 ? 200 : n <= 96 ? 403 : n === 97 ? 429 : n === 98 ? 504 : 503
    recordCode(res, res.statusCode === 200 ? 200 : 40301)
    now += n
    res.end()
    res.emit('finish')
    res.emit('close')
    socket.destroy()
  }
  const snapshot = monitor.snapshot()
  assert.doesNotMatch(JSON.stringify(snapshot), /private|employee|token|secret/u)
  assert.equal(snapshot.groups.length, 1)
  const row = snapshot.groups[0]
  assert.deepEqual(row.counts, { ok: 93, client: 3, limited: 1, service: 2, timeout: 1, protocol: 0 })
  assert.equal(row.failureRate, 0.07)
  assert.deepEqual([row.p50Ms, row.p95Ms, row.p99Ms], [50, 95, 99])
  assert.equal(httpOutcome(200, 40901, true), 'protocol')
  assert.equal(httpOutcome(200, 200, false), 'protocol')
})

test('连续慢请求、超时触发告警，无数据不恢复，足量且连续的正常窗口解除告警', () => {
  let now = 0
  const monitor = createMonitor(() => now, () =>
    ({ slowMs: 100, maxFailureRate: 0.1, minSamples: 2, breachWindows: 2, recoveryWindows: 2 }))
  const window = (n: number, ms = 50, timeout = false) => {
    for (let i = 0; i < n; i++) {
      const done = monitor.begin('GET /api/v1/memories')
      now += ms
      done(timeout ? 'timeout' : 'ok')
      done('service')
    }
    return monitor.snapshot().groups[0]
  }
  assert.equal(monitor.snapshot().state, '无数据')
  assert.equal(window(1).state, '样本不足')
  assert.equal(window(2).state, '正常')
  assert.equal(window(2, 101).slow, 2)
  const alert = window(2, 50, true)
  assert.equal(alert.state, '超限')
  assert.deepEqual(alert.baseline, { samples: 2, p95Ms: 50, failureRate: 0 })
  const idle = window(0)
  assert.equal(idle.active, true)
  assert.equal(idle.state, '无数据')
  assert.equal(idle.failureRate, null)
  assert.equal(idle.p95Ms, null)
  assert.equal(window(2).state, '告警中')
  assert.equal(window(2).state, '恢复')
  assert.equal(window(2).active, false)
})

test('202 登记、原单查询和延迟归档独立计时，未结束任务不进入完成窗口', () => {
  let now = 0
  const monitor = createMonitor(() => now)
  const register = monitor.begin('POST /api/v1/image-tasks')
  now = 4
  register(httpOutcome(202, 200, true))
  const query = monitor.begin('GET /api/v1/image-tasks/:id')
  now = 12
  query(httpOutcome(200, 200, true))
  const archive = monitor.begin('model mock download', true)
  assert.deepEqual(monitor.snapshot().groups.map(row => row.p95Ms), [4, 8])
  now += 30_000
  archive('ok')
  const row = monitor.snapshot().groups.find(group => group.metric === 'model mock download')
  assert.equal(row?.p95Ms, 30_000)
  assert.equal(row?.retries, 1)
  assert.equal(row?.slow, 1)
})
