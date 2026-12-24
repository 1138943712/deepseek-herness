import { createHmac, randomBytes, scryptSync } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const secrets = '.local/enterprise'
const slots = ['a','b'] as const
const rootKey = secrets + '/test-account-root'

/** 只在本机按需恢复随机测试密码。根密钥不挂载到任何容器。 */
export function credentials(slot: typeof slots[number]) {
  const username = 'pilot-' + slot
  const password = createHmac('sha256', readFileSync(rootKey)).update(username).digest('base64url').slice(0,22)
  return { username, password }
}

function create(file: string, value: string) {
  writeFileSync(file, value, { mode: 0o600, flag: 'wx' })
}

function prepare() {
  process.umask(0o077)
  for (const dir of ['.local', secrets]) {
    if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
    const info = lstatSync(dir)
    if (!info.isDirectory() || info.uid !== process.getuid?.()) throw Error('需要本人私有目录')
    chmodSync(dir, 0o700)
  }
  if (!existsSync(rootKey)) {
    if (slots.some(slot => existsSync(secrets + '/login_' + slot))) throw Error('测试根密钥丢失，请恢复原凭据')
    create(rootKey, randomBytes(32).toString('hex'))
  }
  for (const db of ['db_admin', 'db_app', 'db_worker']) {
    const path = secrets + '/' + db
    if (!existsSync(path)) create(path, randomBytes(32).toString('base64url'))
  }
  const config = secrets + '/deepseek.env'
  if (!existsSync(config)) create(config, 'DEEPSEEK_API_KEY=\nDEEPSEEK_MEMORY_ENABLED=false\nDEEPSEEK_CHAT_ENABLED=false\n')
  const images = secrets + '/grsai.env'
  if (!existsSync(images)) create(images, 'GRSAI_API_KEY=\nGRSAI_MODEL=gpt-image-2.6\nGRSAI_SUBMIT_ENABLED=false\nGRSAI_SELF_SERVICE_ENABLED=false\n')
  for (const path of [config,images]) {
    const info=lstatSync(path)
    if (!info.isFile() || info.uid !== process.getuid?.()) throw Error('请检查本机服务商配置归属')
    chmodSync(path,0o600)
  }
  for (const slot of slots) {
    const token = secrets + '/memory_' + slot
    if (!existsSync(token)) create(token, randomBytes(32).toString('hex'))
    const path = secrets + '/login_' + slot
    if (existsSync(path)) continue
    const salt = randomBytes(16).toString('hex')
    const hash = scryptSync(credentials(slot).password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 })
    create(path, salt + '.' + hash.toString('hex'))
  }
  console.log('两套测试登录配置已就绪。仅测试环境使用。')
}

if (import.meta.main) {
  const action = process.argv[2]
  if (action === 'prepare') prepare()
  else if (action === 'accounts') {
    if (!process.stdout.isTTY) throw Error('仅允许在本机交互式终端显示初始测试密码')
    for (const slot of slots) {
      const account = credentials(slot)
      const host = slot === 'a' ? '127.0.0.1:18681' : 'localhost:18682'
      console.log('\n工作区 ' + slot.toUpperCase() + '  http://' + host + '/portal')
      console.log('账号  ' + account.username + '\n密码  ' + account.password)
    }
  } else if (action === 'copy-a' || action === 'copy-b') {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('仅限本机交互终端操作')
    const slot = action === 'copy-a' ? 'a' : 'b'
    execFileSync('/usr/bin/pbcopy', [], { input: credentials(slot).password })
    console.log('已复制工作区 ' + slot.toUpperCase() + ' 的密码。粘贴后请用其他内容覆盖剪贴板。')
  } else if (action === 'open') {
    execFileSync('/usr/bin/open', ['http://127.0.0.1:18681/portal','http://localhost:18682/portal'])
  } else throw Error('未知操作')
}
