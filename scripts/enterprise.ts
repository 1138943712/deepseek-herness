import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { parseEnv } from 'node:util'
import { accounts, lanOrigin, portalUrl, type Slot } from '../packages/contracts/session.ts'

const secrets = '.local/enterprise'
const slots = ['a','b'] as const
const rootKey = secrets + '/test-account-root'
const override = secrets + '/test-password'
const adminRecord = secrets + '/login_admin'
const composeFiles = 'compose.yaml:compose.lan.yaml'

/** 只为本机已分配的地址启用内网监听。保留其他项目已有的环境配置。 */
function enableLan(address: string) {
  const origin = lanOrigin(address)
  const addresses = Object.values(networkInterfaces()).flat()
  if (!origin || !addresses.some(item => item?.family === 'IPv4' && !item.internal && item.address === address)) {
    throw Error('请使用本机当前的内网 IPv4 地址')
  }
  const content = 'COMPOSE_FILE=' + composeFiles + '\nPILOT_LAN_IP=' + address + '\n'
  if (existsSync('.env')) {
    const info = lstatSync('.env')
    const previous = readFileSync('.env','utf8')
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
      !/^COMPOSE_FILE=compose\.yaml:compose\.lan\.yaml\nPILOT_LAN_IP=[\d.]+\n$/u.test(previous)) {
      throw Error('已有其他 .env 配置，请保留原内容并单独配置内网入口')
    }
    writeFileSync('.env',content)
  } else create('.env', content)
  console.log('内网入口配置已保存，重建 portal 后使用 ' + origin + '/portal')
}

function configuredLan() {
  if (!existsSync('.env')) return
  const config = parseEnv(readFileSync('.env','utf8'))
  if (config.COMPOSE_FILE === composeFiles) return lanOrigin(config.PILOT_LAN_IP)
}

// 账号工具和本机验收需要取回测试密码。容器只接收独立的带盐哈希。
function passwordKey() {
  return createHmac('sha256', readFileSync(rootKey)).update('pilot-test-password').digest()
}

function sharedPassword() {
  const data = readFileSync(override)
  if (data.length <= 28) throw Error('测试密码配置无效')
  const cipher = createDecipheriv('aes-256-gcm', passwordKey(), data.subarray(0,12))
  cipher.setAuthTag(data.subarray(12,28))
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')
}

export function credentials(slot: Slot) {
  const username = accounts[slot]
  const password = existsSync(override) ? sharedPassword()
    : createHmac('sha256', readFileSync(rootKey)).update(username).digest('base64url').slice(0,22)
  return { username, password }
}

function create(file: string, value: string | Buffer) {
  writeFileSync(file, value, { mode: 0o600, flag: 'wx' })
}

function loginHash(password: string) {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 })
  return salt + '.' + hash.toString('hex')
}

/** 管理员凭据与两个员工账号分开初始化。只接受标准输入，拒绝把明文作为参数传递。 */
function setAdminPassword(disable: boolean) {
  if (process.argv.length !== 3) throw Error('管理员凭据不得通过参数传入')
  process.umask(0o077)
  for (const path of ['.local', secrets, adminRecord]) {
    const info = lstatSync(path)
    if (info.uid !== process.getuid?.() || info.mode & 0o077 ||
      (path === adminRecord ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())) {
      throw Error('请检查本机管理员凭据的权限和归属')
    }
  }
  let record = 'disabled'
  if (!disable) {
    if (process.stdin.isTTY) throw Error('请通过无回显的标准输入设置管理员密码')
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/u, '')
    if (password.length < 6 || password.length > 256 || !password.trim() || /[\p{Cc}]/u.test(password)) {
      throw Error('管理密码长度需为 6 至 256 个字符，不能包含控制字符')
    }
    record = loginHash(password)
  }
  const staged = adminRecord + '.' + randomBytes(12).toString('hex')
  create(staged, record)
  try { renameSync(staged, adminRecord) }
  finally { if (existsSync(staged)) unlinkSync(staged) }
  console.log('管理员凭据已更新。重建 portal 后生效，原登录会话将失效。')
}

/** 只在本机显式设置。先准备完整文件再替换，重建工作区服务后生效。 */
function setTestPassword() {
  process.umask(0o077)
  const value = readFileSync(0, 'utf8').replace(/\r?\n$/u, '')
  if (value.length < 6 || value.length > 256 || /[\p{Cc}]/u.test(value)) throw Error('测试密码格式无效')
  for (const path of [rootKey, ...slots.map(slot => secrets + '/login_' + slot), override]) {
    if (path === override && !existsSync(path)) continue
    const info = lstatSync(path)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || info.mode & 0o077) {
      throw Error('请检查本机凭据文件的权限与归属')
    }
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', passwordKey(), iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  const files = [
    ...slots.map(slot => ({ path: secrets + '/login_' + slot, data: loginHash(value) })),
    { path: override, data: Buffer.concat([iv, cipher.getAuthTag(), encrypted]) },
  ]
  const suffix = '.' + randomBytes(12).toString('hex')
  const staged: string[] = []
  const previous = new Map<string, Buffer>()
  const changed: string[] = []
  try {
    for (const { path, data } of files) {
      if (existsSync(path)) previous.set(path, readFileSync(path))
      create(path + suffix, data)
      staged.push(path + suffix)
    }
    for (const { path } of files) {
      renameSync(path + suffix, path)
      changed.push(path)
    }
  } catch (error) {
    for (const path of changed.reverse()) {
      const data = previous.get(path)
      if (!data) throw Error('请核对测试密码配置')
      create(path + suffix, data)
      renameSync(path + suffix, path)
    }
    throw error
  } finally {
    for (const file of staged) if (existsSync(file)) unlinkSync(file)
  }
  console.log('双账号测试密码已更新。重建两个工作区服务后生效。')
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
    if (existsSync(override) || slots.some(slot => existsSync(secrets + '/login_' + slot))) throw Error('测试根密钥丢失，请恢复原凭据')
    create(rootKey, randomBytes(32).toString('hex'))
  }
  if (!existsSync(adminRecord)) create(adminRecord, 'disabled')
  for (const db of ['db_admin', 'db_app', 'db_worker', 'db_agent_admin']) {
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
    create(path, loginHash(credentials(slot).password))
  }
  console.log('两套测试登录配置已就绪。仅测试环境使用。')
}

if (import.meta.main) {
  const action = process.argv[2]
  if (action === 'prepare') prepare()
  else if (action === 'set-admin-password' || action === 'disable-admin') setAdminPassword(action === 'disable-admin')
  else if (action === 'set-test-password') setTestPassword()
  else if (action === 'enable-lan') enableLan(process.argv[3])
  else if (action === 'accounts') {
    if (!process.stdout.isTTY) throw Error('仅允许在本机交互式终端显示初始测试密码')
    console.log('本机登录地址  ' + portalUrl)
    const lan = configuredLan()
    if (lan) console.log('内网登录地址  ' + lan + '/portal')
    for (const slot of slots) {
      const account = credentials(slot)
      console.log('\n工作区 ' + slot.toUpperCase())
      console.log('账号  ' + account.username + '\n密码  ' + account.password)
    }
  } else if (action === 'copy-a' || action === 'copy-b') {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('仅限本机交互终端操作')
    const slot = action === 'copy-a' ? 'a' : 'b'
    execFileSync('/usr/bin/pbcopy', [], { input: credentials(slot).password })
    console.log('已复制工作区 ' + slot.toUpperCase() + ' 的密码。粘贴后请用其他内容覆盖剪贴板。')
  } else if (action === 'open') {
    execFileSync('/usr/bin/open', [portalUrl])
  } else throw Error('未知操作')
}
