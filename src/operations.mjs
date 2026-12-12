// Project only operational fields. Full snapshots contain Checkout URLs and
// additional evidence that the operations view has no reason to transport.
const label = value => typeof value === 'string' &&
  /^[a-zA-Z0-9 ._·-]{1,120}$/.test(value) &&
  !/(?:[rs]k_(?:test|live)_|whsec_|_secret_)/i.test(value) ? value : null
const cents = n => Number.isSafeInteger(n) && n>=0 ? n : null
const hash = value => /^[a-f0-9]{64}$/.test(value) ? value : null
const stamp = value => typeof value==='string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null

// An inbox row can arrive before a payment is linked. Associate it with the
// original session/payment across attempts, then fall back to order metadata.
function inspect(ledger, mode) {
  const db=ledger.db
  const counts=db.prepare(`
    SELECT count(*) history, count(DISTINCT run) runs, max(seq) version,
      (SELECT count(*) FROM commands) commands,
      (SELECT count(*) FROM inbox) events,
      (SELECT count(*) FROM inbox WHERE done=0) pending,
      (SELECT count(*) FROM releases) releases,
      (SELECT count(*) FROM usage) usage
    FROM history`).get()
  const recent=db.prepare(`
    SELECT h.run, h.snapshot, g.firstAt, g.total, h.at,
      c.payload command, r.payload clearance, u.payload fee
    FROM (SELECT run, min(at) firstAt, count(*) total, max(seq) lastSeq
          FROM history GROUP BY run ORDER BY lastSeq DESC LIMIT 25) g
    JOIN history h ON h.seq=g.lastSeq
    LEFT JOIN commands c ON h.run=c.run
    LEFT JOIN releases r ON h.run=r.run
    LEFT JOIN usage u ON h.run=u.run
    ORDER BY h.seq DESC`).all()
  const history=db.prepare(`
    SELECT seq, at, actor, action, hash, json_extract(snapshot,'$.sessionId') session,
      json_extract(snapshot,'$.payment.id') payment
    FROM history WHERE run=? ORDER BY seq DESC LIMIT 100`)
  const references=new Map()
  const runs=recent.map(row=>{
    const state=JSON.parse(row.snapshot)
    const c=JSON.parse(row.command), r=JSON.parse(row.clearance), u=JSON.parse(row.fee)
    const id=label(row.run)
    const activity=history.all(row.run).map(item=>{
      if (item.session) references.set(item.session,id)
      if (item.payment) references.set(item.payment,id)
      return {seq:item.seq, at:stamp(item.at), actor:label(item.actor), action:label(item.action), hash:hash(item.hash)}
    })
    return {
      id, po:label(state.order.po), opened:stamp(row.firstAt), updated:stamp(row.at),
      total:row.total, activity, events:[], attempt:cents(state.attempt), review:!!state.exception,
      sessionId:label(state.sessionId), paymentId:label(state.payment.id), paymentStatus:label(state.payment.status),
      held:cents(state.payment.amountCapturable), collected:cents(state.payment.amountReceived),
      invoice:label(state.order.invoice.revision), ticket:label(state.order.ticket?.ticket),
      command:c && {at:stamp(c.requestedAt), amount:cents(c.amountCents), decision:hash(c.decisionHash)},
      release:r && {at:stamp(r.at), id:label(r.id), amount:cents(r.amountCents), eventId:label(r.eventId)},
      usage:u && {at:stamp(u.timestamp), id:label(u.transactionId), status:label(u.status),
        attempts:cents(u.attempts), fee:cents(u.feeCents)},
      pickup:stamp(state.pickedUpAt)
    }
  })
  const byRun=new Map(runs.map(s=>[s.id,s]))
  for (const row of db.prepare('SELECT id,type,received,summary,done FROM inbox ORDER BY rowid DESC').iterate()) {
    const e=JSON.parse(row.summary)
    const run=byRun.get(references.get(e.objectId) || references.get(e.paymentId) || e.orderId)
    if (run) run.events.push({
      id:label(row.id), type:label(row.type), at:stamp(row.received), processed:row.done===1,
      amount:e.currency==='usd' ? cents(e.received) : null
    })
  }
  return {
    at:new Date().toISOString(), mode, counts, runs,
    intact:ledger.intact(),
    sqlite:db.prepare('SELECT sqlite_version() version').get().version,
    journal:db.prepare('PRAGMA journal_mode').get().journal_mode
  }
}

export function operations(ledger,mode) {
  // State, counts and audit checks belong to a single consistent read.
  const {db}=ledger
  db.exec('SAVEPOINT operations_read')
  try { return inspect(ledger,mode) }
  finally { db.exec('RELEASE operations_read') }
}
