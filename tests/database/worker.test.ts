import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sweep, type WorkerClient } from '../../apps/worker/main.ts'

const bindings = [{ employee_id: '101', auth_version: 3 }, { employee_id: '102', auth_version: 1 }]

function fixture(rows: unknown[], results: unknown[]) {
  const calls: { sql: string, args: unknown[] }[] = []
  const released: boolean[] = []
  const client: WorkerClient = {
    async query(sql, args = []) {
      calls.push({ sql, args })
      if (sql.startsWith('SELECT employee_id')) return { rows }
      if (sql.startsWith('SELECT app.check_next')) {
        const completed = results.shift()
        if (completed instanceof Error) throw completed
        return { rows: [{ completed }] }
      }
      return { rows: [] }
    },
    release(discard) { released.push(discard) },
  }
  return { calls, released, pool: { async connect() { return client } } }
}

test('仅按可信绑定按员工分事务领取，每次独立执行编号，失效版本不算成功', async () => {
  const { calls, pool, released } = fixture(bindings, [true, false])
  assert.equal(await sweep(pool), 1)
  assert.deepEqual(released, [false])
  assert.deepEqual(calls[0], {
    sql: 'SELECT employee_id, auth_version FROM app.employee_binding WHERE status_code = $1 ORDER BY employee_id',
    args: [10],
  })
  const commands = ['BEGIN', "SELECT set_config('app.employee_id', $1, true)",
    'SELECT app.check_next($1, $2) AS completed', 'COMMIT']
  assert.deepEqual(calls.slice(1).map(call => call.sql), [...commands, ...commands])
  assert.deepEqual([calls[2].args, calls[6].args], [['101'], ['102']])
  assert.deepEqual([calls[3].args[0], calls[7].args[0]], [3, 1])
  assert.notEqual(calls[3].args[1], calls[7].args[1])
})

test('失效绑定清单不领取，运行时布尔结果不接受数字或字符串替代', async () => {
  const forged = fixture([{ employee_id: '101 OR 1=1', auth_version: 1 }], [true])
  await assert.rejects(sweep(forged.pool), /绑定清单无效/)
  assert.equal(forged.calls.length, 1)
  assert.deepEqual(forged.released, [true])
  for (const result of [1, 'true', null, new Error('核验失败')]) {
    const { calls, pool, released } = fixture(bindings, [result])
    await assert.rejects(sweep(pool), /核验/)
    assert.equal(calls.at(-1)?.sql, 'ROLLBACK')
    assert.equal(calls.filter(call => call.sql === 'BEGIN').length, 1)
    assert.deepEqual(released, [true])
  }
})

test('无有效绑定时不设置员工身份，也不领取任务', async () => {
  const { calls, pool, released } = fixture([], [])
  assert.equal(await sweep(pool), 0)
  assert.equal(calls.length, 1)
  assert.deepEqual(released, [false])
})
