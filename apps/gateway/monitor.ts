import type { IncomingMessage, ServerResponse } from 'node:http'
import { httpMetric, httpOutcome, metrics, pilotLimits } from '../pilot/monitor.ts'
import type { Store } from './store.ts'

const codes = new WeakMap<ServerResponse, number>()

/** 只传业务码，不截获请求体、响应体或文件，也不覆盖框架的写入方法。 */
export function recordCode(res: ServerResponse, code: number) {
  codes.set(res, code)
}

export function observe(req: IncomingMessage, res: ServerResponse, monitor = metrics) {
  const metric = httpMetric(req.method, req.url)
  if (!metric) return
  const end = monitor.begin(metric)
  const close = (complete: boolean) => {
    const durationMs = end(httpOutcome(res.statusCode, codes.get(res) ?? 200, complete))
    if (durationMs === undefined || durationMs <= pilotLimits(metric).slowMs) return
    const id = res.getHeader('X-Request-Id')
    const requestId = typeof id === 'string' && /^[0-9a-f-]{36}$/u.test(id) ? id : undefined
    console.log(JSON.stringify({ event: 'slow-http', metric, requestId, durationMs }))
  }
  res.once('finish', () => close(true))
  res.once('close', () => close(res.writableFinished))
}

// 各入口在自己的 RLS 事务中只查数字汇总。已结束任务按库中登记和终态时间计算，
// 等待中的年龄不混入完成分位数。累计值可跨重启对照，不能对多个窗口累加。
export async function jobSnapshot(store: Store) {
  return store.reconcile(async (db, who, active) => {
    const { rows } = await db.query(`
      SELECT count(*)::int AS tasks,
        count(*) FILTER (WHERE t.result_code=10)::int AS succeeded,
        count(*) FILTER (WHERE t.result_code=20)::int AS failed,
        count(*) FILTER (WHERE t.result_code=30)::int AS unknown,
        count(t.frozen_at)::int AS frozen,
        count(*) FILTER (WHERE t.stage_code<>50 AND t.frozen_at IS NULL AND t.reviewed_at IS NULL)::int AS pending,
        count(*) FILTER (WHERE t.stage_code=40 AND t.next_at IS NULL AND t.execution_id IS NULL)::int
          AS "archivePaused",
        round(1000 * extract(epoch FROM max(now()-t.created_at)
          FILTER (WHERE t.stage_code<>50 AND t.frozen_at IS NULL AND t.reviewed_at IS NULL)))::float8 AS "oldestPendingMs",
        round(1000 * extract(epoch FROM max(now()-t.created_at)
          FILTER (WHERE t.stage_code IN (20,30) AND t.reviewed_at IS NULL)))::float8 AS "oldestUnconfirmedMs",
        round(1000 * extract(epoch FROM percentile_disc(0.95)
          WITHIN GROUP (ORDER BY t.updated_at-t.created_at) FILTER (WHERE t.stage_code=50)))::float8
          AS "finishedP95Ms",
        round(1000 * extract(epoch FROM avg(a.created_at-t.created_at)))::float8 AS "avgQueueMs",
        (SELECT count(*)::int FROM app.memory_review WHERE employee_id=$1 AND status_code=50)
          AS "failedReviews"
      FROM app.image_task t LEFT JOIN app.image_attempt a USING (employee_id,task_id)
      WHERE t.employee_id=$1`, [who.employeeId])
    return { scope: active ? '累计' : '仅在途保全', ...rows[0] }
  })
}
