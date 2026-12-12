import {deskCookie} from '../scripts/access.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { start } from '../server.mjs'

// Each test uses its own ephemeral loopback port and empty local ledger. These
// are rehearsal checks, with no credentials, external payments or invoicing.
async function demo(t) {
  const dir = await mkdtemp(join(tmpdir(), 'packpay-http-'))
  const open = () => start({ dir, mode: 'rehearsal', port: 0 })
  let app = await open()
  const cookie=await deskCookie(app.url,dir,'rehearsal')
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const request = (path, init) => fetch(app.url + path, { signal: AbortSignal.timeout(5000), ...init,headers:{cookie,...init?.headers} })
  async function get(path = '/api/state') {
    const response = await request(path)
    assert.equal(response.status, 200, path)
    return response.json()
  }
  async function post(action, fields = {}, origin = app.url) {
    const version = fields.version ?? (await get()).version
    return request('/api/action', {
      method: 'POST',
      headers: { 'content-type':'application/json', origin },
      body: JSON.stringify({action, version, ...fields})
    })
  }
  async function act(action, fields) {
    const response = await post(action, fields)
    const body = await response.json()
    assert.equal(response.status, 200, action + ': ' + (body.error ?? 'failed'))
    return body
  }
  async function blocked(action, fields, origin) {
    const response = await post(action, fields, origin)
    assert.ok(response.status >= 400 && response.status < 500, action + ' must be rejected')
    await response.body.cancel()
  }
  async function waitFor(test) {
    const until = Date.now() + 4000
    for (;;) {
      const state = await get()
      if (test(state)) return state
      if (Date.now() >= until) assert.fail('Timed out. Last payment status ' + state.payment.status)
      await sleep(50)
    }
  }
  const restart = async () => { await app.close(); app = await open() }
  function counts() {
    const db = new DatabaseSync(join(dir, 'rehearsal.sqlite'), { readOnly:true })
    try {
      return ['commands','releases','usage'].map(table => db.prepare('SELECT count(*) AS n FROM '+table).get().n)
    } finally { db.close() }
  }
  return { request, get, act, blocked, post, waitFor, restart, counts }
}

test('PO-1047 corrects gross-weight billing, keeps approval across restart and releases once', async t => {
  const { get, act, blocked, waitFor, restart, counts } = await demo(t)
  const before = await get()
  assert.equal(before.mode, 'rehearsal')
  assert.equal(before.order.po, 'PO-1047')
  assert.equal(before.order.invoice.totalCents, 1040000)
  assert.equal(before.release, null)
  assert.equal((await get('/api/verify')).status, 'pending')
  const hold = await act('accept')
  assert.equal(hold.payment.status, 'requires_capture')
  assert.equal(hold.payment.amountCapturable, 1050000)
  assert.equal(hold.payment.amountReceived, 0)
  assert.equal(hold.release, null)
  assert.equal(hold.usage, null)
  const short = await act('ticket', {ticket:'WH-901'})
  assert.equal(short.order.ticket.netG, 940000)
  assert.equal(short.decision.code, 'OUTSIDE_TERMS')
  await blocked('approve')
  const edited = await act('ticket', {ticket:'WH-902', tamper:true, reason:'Inspect after short delivery'})
  assert.equal(edited.order.ticket.verified, false)
  assert.equal(edited.decision.code, 'INVALID_EVIDENCE')
  await blocked('revise')
  const valid = await act('ticket', {ticket:'WH-902', reason:'Original signed weight receipt'})
  assert.equal(valid.order.ticket.verified, true)
  assert.equal(valid.order.ticket.netG, 970000)
  assert.equal(valid.order.tickets.length, 3)
  assert.equal(valid.decision.code, 'CORRECT_INVOICE')
  assert.equal(valid.decision.correctionCents, 70000)
  assert.equal(valid.review.finding, 'PACKAGING_INCLUDED')
  await blocked('approve')
  const revised = await act('revise')
  assert.deepEqual(revised.order.invoices.map(i=>[i.revision,i.totalCents]), [['A',1040000],['B',970000]])
  await blocked('capture')
  const approved = await act('approve')
  assert.equal(approved.order.approval.amountCents, 970000)
  assert.equal(approved.order.approval.paymentId, hold.payment.id)
  await restart()
  const restored = await get()
  assert.deepEqual(restored.order.approval, approved.order.approval)
  assert.equal(restored.decision.code, 'READY_TO_CAPTURE')
  const pending = await act('capture')
  assert.equal(pending.instruction.amountCents, 970000)
  assert.equal(pending.release, null)
  assert.equal(pending.usage, null)
  assert.deepEqual(counts(), [1,0,0])
  const paid = await waitFor(s=>s.release)
  assert.equal(paid.payment.status, 'succeeded')
  assert.equal(paid.payment.amountReceived, 970000)
  assert.equal(hold.payment.amountCapturable - paid.payment.amountReceived, 80000)
  assert.equal(paid.payment.amountCapturable, 0)
  assert.equal(paid.release.amountCents, 970000)
  assert.ok(paid.release.eventId && paid.release.id)
  assert.equal(paid.pickedUpAt, null)
  assert.equal(paid.usage.feeCents, 200)
  assert.equal(paid.usage.status, 'simulated')
  const report = await get('/api/verify')
  assert.equal(report.status, 'verified')
  assert.ok(report.checks.length >= 5 && report.checks.every(c=>c.ok))
  const replay = await act('replay')
  assert.deepEqual(replay.release, paid.release)
  assert.deepEqual(replay.usage, paid.usage)
  assert.ok(replay.audit.length > paid.audit.length)
  await blocked('capture')
  const handed = await act('pickup')
  assert.ok(Date.parse(handed.pickedUpAt) >= Date.parse(paid.release.at))
  await restart()
  const saved = await get()
  assert.deepEqual(saved.release, paid.release)
  assert.deepEqual(saved.usage, paid.usage)
  assert.equal(saved.pickedUpAt, handed.pickedUpAt)
  assert.deepEqual(counts(), [1,1,1], 'one capture command, one clearance and one fee after replay')
  const exported = await get('/api/audit')
  const rows = Array.isArray(exported) ? exported : exported.audit
  assert.deepEqual(rows.map(row=>row.hash), saved.audit.map(row=>row.hash))
  assert.ok(rows.every((entry,index)=>entry.hash && (!index || entry.seq > rows[index-1].seq)))
  let previous = ''
  for (const {run,at,actor,action,detail,snapshotHash,hash} of rows) {
    const bytes = JSON.stringify([previous,run,at,actor,action,detail,snapshotHash])
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
    previous = hash
  }
  assert.doesNotMatch(JSON.stringify([exported,saved]), /PRIVATE KEY|whsec_|[rs]k_(?:test|live)_/)
  const fresh = await act('reset')
  assert.notEqual(fresh.order.id, saved.order.id)
  assert.equal(fresh.release, null)
  assert.deepEqual(counts(), [1,1,1], 'fresh rehearsal preserves prior records')
})

test('a new weighing invalidates approval, and canceling a hold prevents dispatch', async t => {
  const { get, act, blocked } = await demo(t)
  await blocked('pickup')
  await blocked('ticket', {ticket:'WH-902'})
  const original = await act('accept')
  await act('ticket', {ticket:'WH-902'})
  await act('revise')
  const approved = await act('approve')
  const weighed = await act('ticket', {ticket:'WH-903', grossG:1050000, tareG:70000, reason:'New reading'})
  assert.equal(weighed.order.approval, null)
  assert.equal(weighed.decision.code, 'CORRECT_INVOICE')
  await blocked('capture', {version:approved.version})
  await blocked('capture')
  const canceled = await act('cancel')
  assert.equal(canceled.payment.status, 'canceled')
  await blocked('pickup')
  await blocked('capture')
  assert.equal((await get()).release, null)
  const next = await act('accept')
  assert.notEqual(next.payment.id, original.payment.id)
  assert.equal(next.attempt, original.attempt + 1)
  assert.equal(next.order.approval, null)
})

test('cross-origin and competing requests cannot overwrite one accepted order', async t => {
  const { get, blocked, post } = await demo(t)
  await blocked('accept', {}, 'https://unrelated.example')
  const state = await get()
  assert.equal(state.consentAt, null)
  const requests = await Promise.all([1,2].map(()=>post('accept', {version:state.version})))
  assert.equal(requests.filter(r=>r.ok).length, 1)
  for (const r of requests) await r.body.cancel()
  const after = await get()
  assert.equal(after.attempt, 1)
  assert.equal(after.payment.amountReceived, 0)
  assert.equal(after.release, null)
})

test('event stream publishes the new version to the dispatch desk', async t => {
  const { request, act } = await demo(t)
  const controller = new AbortController()
  const stream = request('/api/events', { signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]) })
  try {
    const response = await stream
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    const hold = await act('accept')
    let data = ''
    while (!data.split(/\r?\n/).some(line => line.replace(/^data:\s*/, '') === String(hold.version))) {
      const {value,done} = await reader.read()
      assert.equal(done, false)
      data += value
    }
  } finally { controller.abort() }
})

test('a custom PO survives restart, settles on its own terms and stays visible in Operations', async t=>{
  const {act,get,blocked,restart,waitFor}=await demo(t)
  const fields={po:'PO-883',sku:'WEB-500',lot:'LO-1',seal:'SEL-7',product:'Rib knit',buyer:'Boston Clothing',
    exporter:'Tiruppur Textiles',minG:50000,maxG:100000,rateCents:1250,invoiceG:95000}
  const s=await act('create',{fields,orderedG:95000,kind:'purchase'})
  assert.equal(s.order.terms.capCents,125000)
  assert.equal(s.order.invoice.totalCents,118750)
  await act('accept')
  await blocked('create',{fields})
  await act('ticket',{ticket:'WH-905',grossG:95000,tareG:5000,seal:'SEL-7'})
  await act('revise')
  await act('approve')
  await act('capture')
  await waitFor(s=>s.release)
  await restart()
  assert.equal((await get('/api/verify')).status,'verified')
  assert.equal((await get()).payment.amountReceived,112500)
  await act('pickup')
  await act('create',{fields:{...fields,po:'PO-885'},orderedG:95000,kind:'purchase'})
  const ops=await get('/api/operations')
  assert.equal(ops.intact,true)
  assert.equal(ops.counts.runs,3)
  assert.equal(ops.runs[1].po,'PO-883')
  assert.equal(ops.runs[1].release.amount,112500)
  assert.equal(ops.runs[1].events.length,1)
  assert.equal(ops.runs[1].events[0].processed,true)
  assert.equal(ops.runs[0].po,'PO-885')
  assert.doesNotMatch(JSON.stringify(ops),/checkoutUrl|privateKey|webhookSecret|signature/)
})

test('a custom reading controls the charge and a second click cannot repeat it', async t => {
  const { act, post, waitFor, counts } = await demo(t)
  await act('accept')
  const reading = await act('ticket', {ticket:'WH-905', grossG:1050125, tareG:70000})
  assert.equal(reading.order.ticket.netG,980125)
  assert.equal(reading.decision.amountCents,980125)
  await act('revise')
  const approved = await act('approve')
  const replies = await Promise.all([
    post('capture',{version:approved.version,amountCents:1050000}),
    post('capture',{version:approved.version})
  ])
  assert.equal(replies.filter(r=>r.ok).length,1)
  for (const r of replies) await r.body.cancel()
  const settled = await waitFor(s=>s.release)
  assert.equal(settled.payment.amountReceived,980125)
  assert.equal(settled.release.amountCents,980125)
  assert.deepEqual(counts(),[1,1,1])
})
