import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { confidence, normalize } from './recall.js'

const DAY = 86_400_000
const CANDIDATE_TTL = 30 * DAY
const MAX_ATTEMPTS = 3
const MIN_CONFIDENCE = 0.55

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, root TEXT NOT NULL, version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('candidate','active','dormant','superseded')),
  title TEXT NOT NULL, rule TEXT NOT NULL, scene TEXT NOT NULL, keywords TEXT NOT NULL,
  kind TEXT NOT NULL, global INTEGER NOT NULL, fingerprint TEXT NOT NULL,
  support INTEGER NOT NULL, against INTEGER NOT NULL,
  createdAt INTEGER NOT NULL, confirmedAt INTEGER NOT NULL, recalledAt INTEGER, recallCount INTEGER NOT NULL DEFAULT 0,
  replaces TEXT
);
CREATE TABLE IF NOT EXISTS evidence (
  memory TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  session TEXT NOT NULL, event TEXT NOT NULL, action TEXT NOT NULL, quote TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  event TEXT PRIMARY KEY, session TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending','done','skipped','failed')),
  payload TEXT, attempts INTEGER NOT NULL DEFAULT 0, reasons TEXT NOT NULL DEFAULT '[]',
  recalled INTEGER NOT NULL DEFAULT 0, violated INTEGER NOT NULL DEFAULT 0, learned INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memories_status ON memories(status);
CREATE INDEX IF NOT EXISTS evidence_memory ON evidence(memory);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state, at);
`

const fingerprint = (rule, scene) => normalize(`${rule}|${scene}`).replace(/[\s\p{P}]+/gu, '')
const hydrate = row => row && { ...row, global: row.global === 1, keywords: JSON.parse(row.keywords) }

export class MemoryStore {
  constructor(path, { clock = Date.now } = {}) {
    this.clock = clock
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    if (path !== ':memory:') chmodSync(path, 0o600)
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;')
    this.db.exec(SCHEMA)
  }

  close() { this.db.close() }

  get(id) { return hydrate(this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id)) }

  list(...statuses) {
    const marks = statuses.map(() => '?').join(',')
    return this.db.prepare(`SELECT * FROM memories WHERE status IN (${marks}) ORDER BY confirmedAt DESC`).all(...statuses).map(hydrate)
  }

  /** 同一事件只入队一次；未通过筛选的只记原因，不存原文。 */
  enqueue({ event, session, payload, reasons = [], recalled = 0 }) {
    const state = payload ? 'pending' : 'skipped'
    return this.db.prepare('INSERT OR IGNORE INTO jobs (event, session, state, payload, reasons, recalled, at) VALUES (?,?,?,?,?,?,?)')
      .run(event, session, state, payload ? JSON.stringify(payload) : null, JSON.stringify(reasons), recalled, this.clock()).changes === 1
  }

  pending(limit = 20) {
    return this.db.prepare("SELECT * FROM jobs WHERE state = 'pending' ORDER BY at, rowid LIMIT ?").all(limit)
      .map(row => ({ ...row, payload: JSON.parse(row.payload), reasons: JSON.parse(row.reasons) }))
  }

  fail(event) {
    this.db.prepare(`UPDATE jobs SET attempts = attempts + 1,
      state = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
      payload = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN NULL ELSE payload END WHERE event = ? AND state = 'pending'`).run(event)
  }

  /** 记忆变更与任务完成在同一事务里提交，重放不会重复计数。 */
  complete(job, items, rejected = []) {
    return this.#transaction(() => {
      const current = this.db.prepare('SELECT state FROM jobs WHERE event = ?').get(job.event)
      if (current?.state !== 'pending') return []
      const results = items.map(item => this.#apply(item, job)).filter(Boolean)
      this.db.prepare("UPDATE jobs SET state = 'done', payload = NULL, reasons = ?, violated = ?, learned = ? WHERE event = ?")
        .run(JSON.stringify([...job.reasons, ...rejected]), Number(items.some(i => i.action === 'violated')), results.length, job.event)
      return results
    })
  }

  markRecalled(ids) {
    const statement = this.db.prepare('UPDATE memories SET recalledAt = ?, recallCount = recallCount + 1 WHERE id = ?')
    for (const id of ids) statement.run(this.clock(), id)
  }

  /** 连同历史版本和依据原话一起物理删除。 */
  forget(id) {
    const memory = this.get(id)
    if (!memory) return 0
    return Number(this.db.prepare('DELETE FROM memories WHERE root = ?').run(memory.root).changes)
  }

  prune() {
    return Number(this.db.prepare("DELETE FROM memories WHERE status = 'candidate' AND confirmedAt < ?").run(this.clock() - CANDIDATE_TTL).changes)
  }

  stats() {
    const counts = Object.fromEntries(this.db.prepare('SELECT status, COUNT(*) n FROM memories GROUP BY status').all().map(r => [r.status, r.n]))
    const week = (from, to) => {
      const row = this.db.prepare("SELECT COUNT(*) turns, COALESCE(SUM(violated),0) violated FROM jobs WHERE recalled > 0 AND state != 'pending' AND at >= ? AND at < ?")
        .get(this.clock() - from * DAY, this.clock() - to * DAY + 1)
      return { recalledTurns: row.turns, repeatedMistakes: row.violated }
    }
    return {
      active: counts.active ?? 0, candidate: counts.candidate ?? 0, dormant: counts.dormant ?? 0,
      last7Days: week(7, 0), previous7Days: week(14, 7),
    }
  }

  #apply(item, job) {
    if (item.action === 'add') {
      const same = this.db.prepare("SELECT id FROM memories WHERE fingerprint = ? AND status != 'superseded'").get(fingerprint(item.rule, item.scene))
      return same ? this.#confirm(same.id, item, job) : this.#insert(item, job)
    }
    const target = this.get(item.target)
    if (!target || target.status === 'superseded') return undefined
    if (item.action === 'confirm' || item.action === 'violated') return this.#confirm(target.id, item, job)
    if (item.action === 'harmful') return this.#oppose(target, item, job)
    if (fingerprint(item.rule, item.scene) === target.fingerprint) return this.#confirm(target.id, item, job)
    if (item.strength !== 'explicit') this.#oppose(target, item, job)
    return this.#insert(item, job, target)
  }

  #insert(item, job, target) {
    const now = this.clock()
    const id = `m${randomBytes(5).toString('hex')}`
    const root = target?.root ?? id
    const version = target ? this.db.prepare('SELECT MAX(version) v FROM memories WHERE root = ?').get(root).v + 1 : 1
    const explicit = item.strength === 'explicit'
    this.db.prepare(`INSERT INTO memories (id, root, version, status, title, rule, scene, keywords, kind, global, fingerprint, support, against, createdAt, confirmedAt, replaces)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)`)
      .run(id, root, version, 'candidate', item.title, item.rule, item.scene, JSON.stringify(item.keywords), item.kind, Number(item.global),
        fingerprint(item.rule, item.scene), explicit ? 2 : 1, now, now, target?.id ?? null)
    this.#record(id, item, job)
    if (explicit) this.#activate(id)
    return { id, action: item.action, status: explicit ? 'active' : 'candidate' }
  }

  #confirm(id, item, job) {
    const seen = this.db.prepare("SELECT 1 FROM evidence WHERE memory = ? AND session = ? AND action NOT IN ('harmful','oppose')").get(id, job.session)
    this.#record(id, item, job)
    this.db.prepare('UPDATE memories SET support = support + ?, confirmedAt = ? WHERE id = ?').run(seen ? 0 : 1, this.clock(), id)
    const memory = this.get(id)
    const ready = item.strength === 'explicit' || (memory.status === 'candidate' && memory.support >= 2)
    if (memory.status !== 'active' && ready && (item.strength === 'explicit' || confidence(memory) >= MIN_CONFIDENCE)) this.#activate(id)
    return { id, action: item.action, status: this.get(id).status }
  }

  #oppose(target, item, job) {
    this.#record(target.id, { ...item, action: item.action === 'harmful' ? 'harmful' : 'oppose' }, job)
    this.db.prepare('UPDATE memories SET against = against + 1 WHERE id = ?').run(target.id)
    const updated = this.get(target.id)
    if (item.action === 'harmful' && item.strength === 'explicit' || confidence(updated) < MIN_CONFIDENCE) {
      this.db.prepare("UPDATE memories SET status = 'dormant' WHERE id = ?").run(target.id)
    }
    return { id: target.id, action: item.action, status: this.get(target.id).status }
  }

  /** 同一条规则始终只有一个生效版本。 */
  #activate(id) {
    const { root } = this.get(id)
    this.db.prepare("UPDATE memories SET status = 'superseded' WHERE root = ? AND id != ?").run(root, id)
    this.db.prepare("UPDATE memories SET status = 'active' WHERE id = ?").run(id)
  }

  #record(memory, item, job) {
    this.db.prepare('INSERT INTO evidence (memory, session, event, action, quote, at) VALUES (?,?,?,?,?,?)')
      .run(memory, job.session, job.event, item.action, item.quote, this.clock())
  }

  #transaction(work) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
