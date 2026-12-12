import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import {
  newOrder, submitTicket, evaluate, reviseInvoice, approve, requireCapture, verifyTicket
} from '../src/policy.mjs'

const fields = {
  po: 'po-2035', sku: 'LR-338', lot: 'LOT-6', seal: 'seal-130',
  product: 'Linen rolls', buyer: 'Sparks & Co.', exporter: 'South Lane Mill',
  minG: 10_000, maxG: 12_500, rateCents: 1250, invoiceG: 12_200
}
const payment = {
  id: 'pi_test', currency: 'usd', status: 'requires_capture', amountCapturable: 15625,
  captureBefore: Math.floor(Date.now() / 1000) + 3600
}
const keys = {
  ...generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  }),
  keyId: 'warehouse_test', forwarderId: 'warehouse_04', scaleId: 'scale_04',
  validFrom: Date.now() - 60000, validUntil: Date.now() + 3600000, revoked: false
}

test('custom order freezes exact USD terms, then computes from the signed reading', () => {
  const o = newOrder('ship_new', fields)
  assert.equal(o.standard, false)
  assert.equal(o.po, 'PO-2035')
  assert.equal(o.seal, 'SEAL-130')
  assert.equal(o.terms.capCents, 15625)
  assert.equal(o.invoice.totalCents, 15250)
  assert.match(o.terms.clause, /Linen rolls at USD 12\.50 per net kg, 10 to 12\.5 kg inclusive/)
  assert.throws(() => submitTicket(o, {}, keys), {code:'WEIGHT_READINGS_REQUIRED'})
  const ticket = submitTicket(o, {ticket:'WH-007',grossG:12200,tareG:1000}, keys)
  assert.equal(ticket.verified, true)
  assert.equal(ticket.netG, 11200)
  assert.equal(evaluate(o, payment).correctionCents, 1250)
  assert.equal(reviseInvoice(o).totalCents, 14000)
  approve(o, payment)
  assert.equal(requireCapture(o, payment).amountCents, 14000)
  for (const field of ['buyer','exporter','product','po','sku','lot','seal']) {
    const changed = {...o, [field]:'other'}
    assert.equal(verifyTicket(changed, ticket, keys), false)
    assert.throws(() => requireCapture(changed, payment))
  }
})

test('client cannot set the currency, cap, product hash or unpriced order', () => {
  for (const partial of [
    {currency:'eur'}, {capCents:500000}, {hash:'tampered'}, {po:'bad po'},
    {seal:'a'.repeat(41)}, {product:'<em>untrusted</em>'}, {exporter:' '}, {buyer:undefined},
    {minG:0}, {minG:15000}, {maxG:11000000}, {rateCents:'1000'}, {rateCents:0},
    {maxG:12501}, {invoiceG:12201}, {invoiceG:12200.7}, {rateCents:Number.MAX_SAFE_INTEGER}
  ]) assert.throws(() => newOrder('ship_new', {...fields, ...partial}))

  const singleKg = { ...fields, minG:1000, maxG:1000, invoiceG:1000 }
  for (const rateCents of [49,100000000]) {
    assert.throws(() => newOrder('bad',{...singleKg,rateCents}), {code:'ORDER_AMOUNT_OUT_OF_RANGE'})
  }
  for (const rateCents of [50,99999999]) {
    assert.equal(newOrder('good',{...singleKg,rateCents}).terms.capCents, rateCents)
  }
})

test('standard terms remain available and legacy signatures keep the original field set', () => {
  const o = newOrder()
  assert.equal(o.standard, true)
  assert.equal(o.terms.capCents, 1050000)
  for (const field of ['product','buyer','exporter','standard']) delete o[field]
  const t = o.terms
  const old = [o.id,o.po,o.sku,o.lot,o.seal,t.revision,t.minG,t.maxG,t.rateCents,
    t.capCents,t.currency,t.basis,t.forwarderId,t.clause]
  t.hash = createHash('sha256').update(JSON.stringify(old)).digest('hex')
  const ticket = submitTicket(o, {}, keys)
  assert.equal(verifyTicket(o,ticket,keys),true)
  assert.equal(ticket.netG,970000)
})
