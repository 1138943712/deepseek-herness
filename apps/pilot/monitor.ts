import { readFileSync } from 'node:fs'

// 运维统计只接收固定路由或固定操作名。既不缓存请求对象，也不解析或记录正文。
const routes = [
  '/api/v1/login', '/api/v1/logout', '/api/v1/session', '/api/v1/assets', '/api/v1/memories',
  '/api/v1/image-tasks', '/api/v1/image-tasks/mode', '/api/v1/image-tasks/lookup', '/turn', '/context', '/api/v1/chat',
]
export function httpMetric(method: string | undefined, url: string | undefined) {
  const path = url?.split('?', 1)[0] ?? ''
  if (!path.startsWith('/api/v1/') && path !== '/turn' && path !== '/context') return
  const verb = method && /^(GET|POST|PATCH|DELETE|HEAD|PUT)$/u.test(method) ? method : 'OTHER'
  const file = /^\/api\/v1\/files\/[^/]+\/(thumbnail|preview|download)$/u.exec(path)
  const detail = /^\/api\/v1\/(assets|memories|image-tasks)\/[^/]+$/u.exec(path)
  const route = routes.find(value => value === path) ??
    (file ? '/api/v1/files/:id/' + file[1] : detail ? '/api/v1/' + detail[1] + '/:id' : '/api/v1/other')
  return verb + ' ' + route
}

export interface Limits {
  slowMs: number
  maxFailureRate: number
  minSamples: number
  breachWindows: number
  recoveryWindows: number
}

type Outcome = 'ok' | 'client' | 'limited' | 'service' | 'timeout' | 'protocol'
export function httpOutcome(status: number, code: number, complete: boolean): Outcome {
  if (status === 408 || status === 504) return 'timeout'
  if (!complete) return 'protocol'
  if (status === 429) return 'limited'
  if (status >= 500) return 'service'
  if (status >= 400) return 'client'
  return status >= 200 && status < 300 && code === 200 ? 'ok' : 'protocol'
}

function windowCounts() {
  return {
    counts: { ok: 0, client: 0, limited: 0, service: 0, timeout: 0, protocol: 0 },
    retries: 0, slow: 0, total: 0, ms: new Array<number>(),
  }
}
interface Alert {
  active: boolean
  high: number
  low: number
  baseline?: { samples: number; p95Ms: number; failureRate: number }
}
function evaluate(alert: Alert, limits: Limits, n: number, p95: number | null, rate: number | null) {
  if (n < limits.minSamples || rate === null || p95 === null) {
    alert.high = alert.low = 0
    return n === 0 ? '无数据' : '样本不足'
  }
  const exceeded = rate > limits.maxFailureRate || p95 > limits.slowMs
  alert.high = exceeded ? alert.high + 1 : 0
  alert.low = exceeded ? 0 : alert.low + 1
  if (!alert.active && alert.high >= limits.breachWindows) {
    alert.active = true
    return '超限'
  }
  if (alert.active && alert.low >= limits.recoveryWindows) {
    alert.active = false
    return '恢复'
  }
  return alert.active ? '告警中' : exceeded ? '观察' : '正常'
}

/** 试点先采集基线。下列阈值是本机观察设置，不能作为已承诺的生产目标。 */
export function pilotLimits(metric: string): Limits {
  const slowMs = metric.startsWith('model ') ? 15000 : metric.includes('/files/') ? 3000 : 1000
  return { slowMs, maxFailureRate: 0.1, minSamples: 10, breachWindows: 2, recoveryWindows: 2 }
}

/** 用单调时钟计算耗时。窗口归属以结束时刻为准，每条请求仅首个结束信号生效。 */
export function createMonitor(now = () => performance.now(), limits = pilotLimits) {
  let start = now()
  const values = new Map<string, ReturnType<typeof windowCounts>>()
  const alerts = new Map<string, Alert>()
  function begin(metric: string, retry = false) {
    const since = now()
    let done = false
    return (outcome: Outcome) => {
      if (done) return
      done = true
      const elapsed = Math.max(0, Math.round(now() - since))
      const row = values.get(metric) ?? windowCounts()
      values.set(metric, row)
      row.total++
      row.counts[outcome]++
      if (retry) row.retries++
      if (elapsed > limits(metric).slowMs) row.slow++
      // 计数覆盖整窗。异常高流量时限制分位数样本内存，显式输出分位样本量。
      if (row.ms.length < 4096) row.ms.push(elapsed)
      return elapsed
    }
  }
  function snapshot() {
    const end = now()
    const windowMs = Math.round(end - start)
    start = end
    const groups = []
    for (const metric of new Set([...alerts.keys(), ...values.keys()])) {
      const row = values.get(metric) ?? windowCounts()
      const config = limits(metric)
      const alert: Alert = alerts.get(metric) ?? { active: false, high: 0, low: 0 }
      const { total, counts, slow, retries, ms } = row
      ms.sort((a, b) => a - b)
      const percentile = (p: number) => ms[Math.ceil(ms.length * p) - 1] ?? null
      const p95Ms = percentile(0.95)
      const failureRate = total ? (total - counts.ok) / total : null
      const state = evaluate(alert, config, total, p95Ms, failureRate)
      if (state === '正常' && !alert.baseline && p95Ms !== null && failureRate !== null) {
        alert.baseline = { samples: total, p95Ms, failureRate }
      }
      // 无数据不能解除先前告警。无告警的空组报告一次后释放。
      if (total || alert.active) alerts.set(metric, alert)
      else alerts.delete(metric)
      groups.push({ metric, total, counts, retries, slow, failureRate, percentileSamples: ms.length,
        p50Ms: percentile(0.5), p95Ms, p99Ms: percentile(0.99), state, active: alert.active,
        baseline: alert.baseline ?? null, limits: config })
    }
    values.clear()
    return { windowMs, state: groups.some(group => group.total) ? '有数据' : '无数据', groups }
  }
  return { begin, snapshot }
}

export const metrics = createMonitor()

export function startReports(component: 'gateway' | 'mock' | 'workspace', extra?: () => Promise<unknown>) {
  const manifest = new URL(import.meta.url.endsWith('.ts') ? '../../package.json' : '../../../package.json', import.meta.url)
  const pkg: unknown = JSON.parse(readFileSync(manifest, 'utf8'))
  const version = pkg && typeof pkg === 'object' && 'version' in pkg && typeof pkg.version === 'string' &&
    /^\d+\.\d+\.\d+$/u.test(pkg.version) ? pkg.version : 'unknown'
  async function report() {
    const base = { event: 'monitor-v1', at: new Date().toISOString(), environment: 'pilot', component, version,
      excludes: ['health', 'static', 'relay'], ...metrics.snapshot() }
    const jobs = await extra?.().catch(() => ({ state: '采集失败' }))
    console.log(JSON.stringify({ ...base, jobs }))
  }
  const tick = () => void report().catch(() => console.error('运行指标汇总失败'))
  tick()
  return setInterval(tick, 60_000).unref()
}
