import { execFileSync } from 'node:child_process'
import { chromium, type WebSocket } from 'playwright-core'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { credentials } from '../../scripts/enterprise.ts'
import { pilotOrigin as origin } from '../../packages/contracts/session.ts'

// 只在本机合成账号试点中显式运行，停用会中止 A 的所有有效会话。
function sql(statement: string) {
  return execFileSync('docker', ['compose','exec','-T','db','psql','-X','-qAt','-U','postgres','-d','pilot',
    '-v','ON_ERROR_STOP=1','-c',statement],{encoding:'utf8',timeout:15000}).trim()
}

const where = 'employee_id=101 AND slot_code=10'
let stage = '准备'

async function test() {
  assert.ok(process.argv.includes('--test-account-a'))
  const version = Number(sql('SELECT auth_version FROM app.employee_binding WHERE status_code=10 AND ' + where))
  assert.ok(Number.isSafeInteger(version) && version > 0)
  assert.equal(sql('SELECT count(*) FROM app.asset_check WHERE employee_id=101 AND checked_at IS NULL AND frozen_at IS NULL'),'0')
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const page = await browser.newPage({locale:'zh-CN'})
    const sockets:WebSocket[] = []
    page.on('websocket', socket => sockets.push(socket))
    const account = credentials('a')
    await page.goto(origin + '/portal')
    await page.locator('#username').fill(account.username)
    await page.locator('#password').fill(account.password)
    await page.locator('#login').click()
    stage = '打开受保护连接'
    await page.frameLocator('#workspace').locator('[data-composer-input]').first().waitFor({timeout:20000})
    const connected = sockets.filter(socket => !socket.isClosed())
    assert.ok(connected.length)
    stage = '撤权与断连'
    try {
      assert.equal(sql('UPDATE app.employee_binding SET status_code=20 WHERE ' + where +
        ' AND status_code=10 AND auth_version=' + version + ' RETURNING status_code'),'20')
      assert.equal((await page.request.get(origin + '/api/v1/assets')).status(),401)
      for (let attempt=0;attempt<70 && connected.some(s => !s.isClosed());attempt++) await wait(100)
      assert.ok(connected.every(s => s.isClosed()))
      await page.locator('#login').waitFor({timeout:20000})
      assert.equal(await page.locator('#workspace').count(),0)
    } finally {
      const restored = sql('UPDATE app.employee_binding SET status_code=10 WHERE ' + where +
        ' AND status_code=20 AND auth_version=' + (version+1) + ' RETURNING auth_version')
      assert.equal(Number(restored),version+2)
    }
    stage = '旧会话不可恢复'
    assert.equal((await page.request.get(origin + '/api/v1/assets')).status(),401)
    console.log('通过 · A 测试账号停用时旧会话和长连接失效，重新启用后旧会话仍被拒绝')
  } finally {
    await browser.close()
  }
}

test().catch(() => {
  console.error('未通过 · ' + stage + '，请核查试点 A 的绑定状态')
  process.exitCode=1
})
