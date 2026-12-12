import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const digest = text => createHash('sha256').update(text).digest('hex')
const fingerprint = ({previous, run, at, actor, action, detail, snapshotHash}) =>
  digest(JSON.stringify([previous, run, at, actor, action, detail, snapshotHash]))

// Single process, one active shipment per database. Every transition gets an immutable snapshot.
export class Ledger {
  constructor(dir, mode) {
    const db = this.db = new DatabaseSync(join(dir, mode + '.sqlite'))
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY, run TEXT, at TEXT, actor TEXT, action TEXT, detail TEXT,
        previous TEXT, hash TEXT UNIQUE, snapshotHash TEXT, snapshot TEXT);
      CREATE TRIGGER IF NOT EXISTS append_only BEFORE UPDATE ON history BEGIN SELECT RAISE(ABORT, 'append only'); END;
      CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON history BEGIN SELECT RAISE(ABORT, 'append only'); END;
      CREATE TABLE IF NOT EXISTS inbox (
        merchant TEXT, id TEXT, type TEXT, received TEXT, summary TEXT, done INTEGER DEFAULT 0, PRIMARY KEY(merchant,id));
      CREATE TABLE IF NOT EXISTS releases (run TEXT PRIMARY KEY, payment TEXT UNIQUE, payload TEXT);
      CREATE TABLE IF NOT EXISTS usage (run TEXT PRIMARY KEY, transaction_id TEXT UNIQUE, payload TEXT);
      CREATE TABLE IF NOT EXISTS commands (payment TEXT PRIMARY KEY, run TEXT UNIQUE, payload TEXT);
    `)
    const latest = db.prepare('SELECT * FROM history ORDER BY seq DESC LIMIT 1').get()
    this.version = latest?.seq ?? 0
    this.current = latest ? JSON.parse(latest.snapshot) : null
    if (!this.intact()) throw Error('Audit chain damaged. Keep shipment on hold.')
  }
  intact() {
    let previous = ''
    for (const row of this.db.prepare('SELECT * FROM history ORDER BY seq').iterate()) {
      if (row.previous !== previous || digest(row.snapshot) !== row.snapshotHash ||
          row.hash !== fingerprint(row)) return false
      previous = row.hash
    }
    return true
  }
  history(run) {
    return this.db.prepare('SELECT seq,run,at,actor,action,detail,hash,previous,snapshotHash FROM history WHERE run=? ORDER BY seq').all(run)
  }
  save(state, actor, action, detail, event) {
    const {db, current} = this
    const run = state.order.id
    const snapshot = JSON.stringify(state)
    const row = {run, at:new Date().toISOString(), actor, action, detail, snapshotHash:digest(snapshot)}
    db.exec('BEGIN IMMEDIATE')
    try {
      const last = db.prepare('SELECT seq, hash FROM history ORDER BY seq DESC LIMIT 1').get()
      if ((last?.seq ?? 0) !== this.version) throw Error('Ledger changed in another process. Restart this instance.')
      row.previous = last?.hash ?? ''
      if (state.instruction && !current?.instruction)
        db.prepare('INSERT INTO commands VALUES(?,?,?)').run(state.payment.id,run,JSON.stringify(state.instruction))
      if (state.release && !current?.release) {
        db.prepare('INSERT INTO releases VALUES(?,?,?)').run(run,state.payment.id,JSON.stringify(state.release))
        db.prepare('INSERT INTO usage VALUES(?,?,?)').run(run,state.usage.transactionId,JSON.stringify(state.usage))
      } else if (state.usage) {
        db.prepare('UPDATE usage SET payload=? WHERE run=?').run(JSON.stringify(state.usage),run)
      }
      if (event) db.prepare('UPDATE inbox SET done=1 WHERE merchant=? AND id=?').run(event.merchant,event.id)
      const result = db.prepare('INSERT INTO history (run,at,actor,action,detail,previous,hash,snapshotHash,snapshot) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(run,row.at,actor,action,detail,row.previous,fingerprint(row),row.snapshotHash,snapshot)
      db.exec('COMMIT')
      this.current = JSON.parse(snapshot)
      this.version = Number(result.lastInsertRowid)
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  receive(e) {
    return this.db.prepare('INSERT OR IGNORE INTO inbox (merchant,id,type,received,summary) VALUES(?,?,?,?,?)')
      .run(e.merchant,e.id,e.type,new Date().toISOString(),JSON.stringify(e)).changes === 1
  }
  pending(merchant) {
    return this.db.prepare('SELECT summary FROM inbox WHERE merchant=? AND done=0 ORDER BY rowid')
      .all(merchant).map(r=>JSON.parse(r.summary))
  }
  close() { this.db.close() }
}
