import assert from 'node:assert/strict'
import { scryptSync } from 'node:crypto'
import { once } from 'node:events'
import { get } from 'node:http'
import { test } from 'node:test'
import { lanOrigin, loginFields, pilotOrigin } from '../../packages/contracts/session.ts'
import { verifyPassword } from '../../apps/gateway/auth.ts'
import { createPortalServer } from '../../apps/gateway/entry.ts'

test('内网入口只接受显式指定的私有 IPv4，默认关闭', () => {
  assert.equal(lanOrigin(), undefined)
  for (const ip of ['10.1.2.3','172.16.0.1','172.31.254.254','192.168.1.6']) {
    assert.equal(lanOrigin(ip), 'http://' + ip + ':18681')
  }
  for (const ip of ['*','0.0.0.0','127.0.0.1','localhost','172.15.3.7','172.32.1.1','169.254.0.1','::1',
    '192.168.0.256','192.168.0.01','192.168.0.1:8080','http://192.168.1.7','192.168.0.9/24',' 10.1.2.3']) {
    assert.throws(() => lanOrigin(ip))
  }
})

test('内网和回环监听分别校验请求来源，访客无法读取工作区', async t => {
  const lan = lanOrigin('192.168.1.10')
  assert.ok(lan)
  for (const [origin, other] of [[lan, pilotOrigin], [pilotOrigin, lan]]) {
    const server = createPortalServer(undefined, origin)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const { port } = address
    function read(path: string, target: string, source: string, site = 'same-origin') {
      return new Promise<number | undefined>((resolve, reject) => {
        const headers = { Host: new URL(target).host, Origin: source, 'Sec-Fetch-Site': site }
        get({ host: '127.0.0.1', port, path, headers,
          signal: AbortSignal.timeout(4000) }, res => {
          res.resume()
          resolve(res.statusCode)
        }).on('error', reject)
      })
    }
    assert.equal(await read('/portal', origin, origin), 200)
    assert.equal(await read('/api/v1/assets', origin, origin), 401)
    assert.equal(await read('/portal', origin, other), 403)
    assert.equal(await read('/portal', other, other), 403)
    assert.equal(await read('/portal', origin, origin, 'cross-site'), 403)
  }
})

test('登录契约拒绝自报员工、实例和非字符串凭据', () => {
  const form = {username:'test-a',password:'synthetic-only'}
  assert.deepEqual(loginFields(form),form)
  for (const input of [null,[],{}, {...form,employeeId:'102'}, {...form,slot:'b'},
    {...form,password:3}, {...form,username:'  '}, {...form,password:'a'.repeat(257)}]) {
    assert.equal(loginFields(input),null)
  }
})

test('密码校验支持正确密码并拒绝错误密码或损坏配置', async () => {
  const salt = 'ac'.repeat(16)
  const hash = scryptSync('sample', salt, 64, { N:131072, r:8, p:1, maxmem:192*1024*1024 })
  const record = salt + '.' + hash.toString('hex')
  assert.equal(await verifyPassword('sample', record),true)
  assert.equal(await verifyPassword('different', record),false)
  await assert.rejects(verifyPassword('sample', ''))
})
