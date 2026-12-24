import { readFileSync } from 'node:fs'
import { Pool, type PoolClient } from 'pg'
import { BindingStatus, Reason } from '../../packages/contracts/enums.ts'

export interface Binding { employeeId: string; version: number }

export class Rejected extends Error {
  constructor(readonlyCode: number = Reason.Unauthenticated) {
    super('操作未获准')
    this.code = readonlyCode
  }
  readonly code: number
}

export function createStore(slot: number) {
  const pool = new Pool({
    host: 'db', port: 5432, database: 'pilot', user: 'pilot_app',
    password: readFileSync('/run/secrets/db_app','utf8').trim(),
    max: 6, connectionTimeoutMillis: 5000, statement_timeout: 5000, lock_timeout: 2500,
    idle_in_transaction_session_timeout: 10000,
  })
  pool.on('error', () => console.error('空闲数据库连接已断开'))
  async function current(): Promise<Binding | undefined> {
    const result = await pool.query<{employee_id:string, auth_version:number}>(
      'SELECT employee_id, auth_version FROM app.employee_binding WHERE slot_code = $1 AND status_code = $2',
      [slot, BindingStatus.Enabled])
    const row = result.rows[0]
    if (row && result.rowCount === 1) return { employeeId: row.employee_id, version: row.auth_version }
  }

  async function transaction<T>(binding: Binding, run: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect()
    let failed = true
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.employee_id', $1, true)", [binding.employeeId])
      const answer = await client.query<{active:boolean}>('SELECT app.binding_active($1) AS active', [binding.version])
      if (!answer.rows[0]?.active) throw new Rejected()
      const result = await run(client)
      await client.query('COMMIT')
      failed = false
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      failed = false
      throw error
    } finally {
      client.release(failed)
    }
  }
  async function audit(who: Binding | undefined, requestId: string, action: number, outcome: number, reason: number | null) {
    const sql = 'SELECT app.audit($1,$2,$3,NULL,$4)'
    const params = [requestId,action,outcome,reason]
    if (who) await transaction(who, client => client.query(sql, params))
    else await pool.query(sql, params)
  }
  return { current, transaction, audit, close: () => pool.end() }
}
export type Store = ReturnType<typeof createStore>
