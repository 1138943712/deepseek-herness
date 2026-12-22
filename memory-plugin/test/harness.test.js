import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const DSH = process.env.DSH_BIN
const run = promisify(execFile)
const plugin = join(import.meta.dirname, '..')

/** 用真实 dsh 和本地假模型验证插件接线；不验证模型判断力。 */
test('真实 Harness：第一个会话学到的规则进入第二个会话的模型请求', { skip: !DSH && '设置 DSH_BIN 后运行', timeout: 180_000 }, async t => {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (!req.url.endsWith('/messages')) return res.writeHead(404).end('{}')
    const text = JSON.stringify(JSON.parse(body))
    const extracting = text.includes('你负责从员工对 AI 助手说的话里')
    requests.push({ extracting, text })
    const items = text.includes('以后商品图清单要分开统计')
      ? [{ action: 'add', target: null, title: '分开统计', rule: '商品图清单分开统计未知图和缺图 SKU', scene: '整理商品图清单', keywords: ['商品图'], kind: 'procedure', global: false, strength: 'explicit', quote: '以后商品图清单要分开统计' }]
      : []
    const call = !extracting && !text.includes('tool_result') && (text.includes('请列出我的记忆') ? ['memory_list', {}]
      : text.includes('请忘掉') && ['memory_forget', { id: /请忘掉 (m[0-9a-f]+)/.exec(text)[1] }])
    const reply = extracting ? JSON.stringify({ items }) : '好的'
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    send('message_start', { message: { id: 'x', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })
    if (call) {
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'call_1', name: call[0], input: {} } })
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call[1]) } })
    } else {
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: reply } })
    }
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
    send('message_stop', {})
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const home = mkdtempSync(join(tmpdir(), 'dsh-memory-'))
  t.after(() => { server.close(); server.closeAllConnections(); rmSync(home, { recursive: true, force: true }) })
  const options = {
    cwd: home,
    env: { ...process.env, DSH_HOME: join(home, 'dsh'), DEEPSEEK_API_KEY: 'mock', DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` },
  }
  const dsh = (...args) => {
    const task = run(DSH, args, options)
    task.child.stdin.end()
    return task
  }
  await dsh('plugin', '--profile', 'headless', 'add', plugin)
  await dsh('--profile', 'headless', '以后商品图清单要分开统计')
  assert.ok(existsSync(join(home, 'dsh/personal-memory/memory.db')))
  requests.length = 0
  await dsh('--profile', 'headless', '整理这批水杯的商品图清单')
  const main = requests.find(r => !r.extracting && r.text.includes('整理这批水杯') && r.text.includes('<personal-memory>'))
  assert.ok(main, '第二个会话的主请求应包含召回的记忆')
  assert.match(main.text, /商品图清单分开统计未知图和缺图 SKU/)
  const db = new DatabaseSync(join(home, 'dsh/personal-memory/memory.db'), { readOnly: true })
  assert.equal(db.prepare("SELECT COUNT(*) n FROM memories WHERE status = 'active'").get().n, 1)
  const { id } = db.prepare('SELECT id FROM memories').get()
  requests.length = 0
  await dsh('--profile', 'headless', '请列出我的记忆')
  assert.ok(requests.some(r => r.text.includes('tool_result') && r.text.includes('生效 1 条') && r.text.includes(id)))
  await dsh('--profile', 'headless', `请忘掉 ${id}`)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM memories').get().n, 0)
  db.close()
})
