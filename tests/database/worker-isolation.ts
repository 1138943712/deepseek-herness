/** 仅由 test-worker-isolation.sh 在新建内网集群内运行。两个进程只挂载临时 worker 凭据。 */
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { sweep, type WorkerClient } from '../../apps/worker/main.ts'

async function concurrent() {
  const children = [1, 2].map(() => fork(import.meta.filename, ['--isolated', 'claim']))
  const statuses = children.map(child => once(child, 'exit'))
  const deadline = AbortSignal.timeout(15_000)
  try {
    for (const turn of [1, 2]) {
      const ready = await Promise.all(children.map(child => once(child, 'message', { signal: deadline })))
      assert.deepEqual(ready.map(([step]) => step), [turn, turn])
      for (const child of children) child.send('commit')
    }
    assert.deepEqual(await Promise.all(statuses), [[0, null], [0, null]])
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill()
  }
}

async function run(mode: string) {
  const pool = new Pool({
    host: 'db', database: 'pilot', user: 'pilot_worker', max: 1,
    password: (await readFile('/run/secrets/db_worker', 'utf8')).trim(),
    connectionTimeoutMillis: 3000, statement_timeout: 5000, lock_timeout: 2000,
  })
  try {
    const guard = await pool.query(`SELECT current_user='pilot_worker' AND
      current_setting('pilot.worker_isolation',true)='disposable' AS isolated`)
    assert.equal(guard.rows[0]?.isolated, true)
    for (const sql of ['SELECT 1 FROM app.asset', 'SELECT 1 FROM app.asset_check',
      'UPDATE app.asset_check SET employee_id=102 WHERE employee_id=101']) {
      await assert.rejects(pool.query(sql), { code: '42501' })
    }
    const cannotClaimVersionOne = async () => {
      const result = await pool.query('SELECT app.check_next(1,gen_random_uuid()) AS done')
      assert.equal(result.rows[0]?.done, false)
    }
    await cannotClaimVersionOne()
    if (mode === 'claim') {
      let turn = 0
      const completed = await sweep({
        async connect(): Promise<WorkerClient> {
          const client = await pool.connect()
          return {
            async query(sql, values) {
              const result = await client.query(sql, values)
              if (sql.startsWith('SELECT app.check_next')) {
                // SQL 已锁住任务但未提交。两进程均须成功领取各自的一行，串行执行无法通过。
                assert.equal(result.rows[0]?.completed, true)
                const ack = once(process, 'message', { signal: AbortSignal.timeout(10000) })
                process.send?.(++turn)
                assert.equal((await ack)[0], 'commit')
              }
              return result
            },
            release: discard => client.release(discard),
          }
        },
      })
      assert.equal(completed, 2)
      assert.equal(turn, 2)
    } else {
      assert.ok(mode === 'revoked' || mode === 'restored')
      // 旧绑定版本在停用及重新启用后均不能领取，即使此时存在新任务。
      await pool.query('BEGIN')
      await pool.query("SET LOCAL app.employee_id='101'")
      await cannotClaimVersionOne()
      await pool.query('ROLLBACK')
      assert.equal(await sweep(pool), 1)
    }
    await cannotClaimVersionOne()
    assert.equal(await sweep(pool), 0)
  } finally {
    await pool.end()
  }
}

assert.equal(process.argv[2], '--isolated')
const mode = process.argv[3]
if (mode === 'race') await concurrent()
else await run(mode)
