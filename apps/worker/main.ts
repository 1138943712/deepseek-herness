import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { BindingStatus } from '../../packages/contracts/enums.ts'

export interface WorkerClient {
  query(sql: string, parameters?: unknown[]): Promise<{ rows: unknown[] }>
  release(discard: boolean): void
}

interface Binding {
  employee_id: string
  auth_version: number
}

function isBinding(row: unknown): row is Binding {
  return typeof row === 'object' && row !== null
    && 'employee_id' in row && typeof row.employee_id === 'string' && /^[1-9][0-9]{0,18}$/.test(row.employee_id)
    && 'auth_version' in row && typeof row.auth_version === 'number'
    && Number.isSafeInteger(row.auth_version) && row.auth_version > 0
}

/** 一次只处理一名员工的一项任务。版本、停用和执行权均在数据库短事务内复核。 */
async function claim(client: WorkerClient, binding: Binding): Promise<boolean> {
  await client.query('BEGIN')
  try {
    await client.query("SELECT set_config('app.employee_id', $1, true)", [binding.employee_id])
    const result = await client.query(
      'SELECT app.check_next($1, $2) AS completed', [binding.auth_version, randomUUID()],
    )
    const [row] = result.rows
    if (typeof row !== 'object' || row === null || !('completed' in row) || typeof row.completed !== 'boolean') {
      throw new Error('核验事务返回值异常')
    }
    await client.query('COMMIT')
    return row.completed
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

/** 调度只读受限清单，不从命令行、消息或环境接受员工编号。轮转处理以免活跃账号阻塞另一账号。 */
export async function sweep(pool: { connect(): Promise<WorkerClient> }): Promise<number> {
  const client = await pool.connect()
  let discard = true
  try {
    const list = await client.query(
      'SELECT employee_id, auth_version FROM app.employee_binding WHERE status_code = $1 ORDER BY employee_id',
      [BindingStatus.Enabled],
    )
    let count = 0
    for (const binding of list.rows) {
      if (!isBinding(binding)) throw new Error('绑定清单无效')
      if (await claim(client, binding)) count++
    }
    discard = false
    return count
  } finally {
    // 异常时销毁连接，即使回滚本身失败，也不让下一轮继承事务。
    client.release(discard)
  }
}

async function main(): Promise<void> {
  const { Pool } = await import('pg')
  const once = process.argv.includes('--once')
  const password = (await readFile('/run/secrets/db_worker', 'utf8')).trim()
  if (!password) throw new Error('作业凭据为空')
  const pool = new Pool({
    host: 'db', port: 5432, database: 'pilot', user: 'pilot_worker', password,
    max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000, lock_timeout: 2000,
    application_name: 'pilot-worker',
  })
  let stopping = false
  let nextCleanup = 0
  const stop = () => { stopping = true }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  pool.on('error', () => console.error('受限作业数据库空闲连接已断开'))
  try {
    while (!stopping) {
      if (Date.now() >= nextCleanup) {
        const result = await pool.query<{ removed: number }>('SELECT app.prune_memory() AS removed')
        if (result.rows[0].removed) console.info('到期记忆清理完成',result.rows[0].removed)
        nextCleanup = Date.now() + 60 * 60_000
      }
      const count = await sweep(pool)
      if (count) console.info('模拟素材核验已完成', count)
      else if (once) break
      else await delay(1000)
    }
  } finally {
    await pool.end()
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error('受限作业启动或数据库事务失败，已停止')
    process.exitCode = 1
  })
}
