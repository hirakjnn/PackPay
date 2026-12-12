import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newOrder, warehouseKeys, verifyTicket, submitTicket, reviseInvoice, approve,
  priceInCents, settlement, evaluate, requireCapture
} from '../src/policy.mjs';

const dir = mkdtempSync(join(tmpdir(), 'packpay-policy-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const keys = warehouseKeys(dir);
const now = Date.now();
const payment = {
  id: 'pi_order', currency: 'usd', status: 'requires_capture',
  amountCapturable: 1050000, captureBefore: Math.floor(now / 1000) + 7200
};

function approved() {
  const order = newOrder();
  submitTicket(order, {}, keys);
  reviseInvoice(order);
  approve(order, payment);
  return order;
}

test('PO-1047 requires the exporter to correct the draft and approve revision B', () => {
  const o = newOrder();
  assert.equal(evaluate(o, payment).code, 'AWAITING_EVIDENCE');
  const ticket = submitTicket(o, { ticket: 'WH-902' }, keys);
  assert.equal(ticket.netG, 970000);
  assert.equal(ticket.verified, true);
  const result = evaluate(o, payment);
  assert.equal(result.code, 'CORRECT_INVOICE');
  assert.equal(result.correctionCents, 70000);
  assert.equal(result.amountCents, 970000);
  assert.throws(() => approve(o, payment), { code: 'CORRECT_INVOICE' });
  const invoice = reviseInvoice(o);
  assert.equal(invoice.revision, 'B');
  assert.equal(invoice.totalCents, 970000);
  assert.equal(o.invoices[0].totalCents, 1040000);
  assert.throws(() => requireCapture(o, payment), { code: 'AWAITING_APPROVAL' });
  const approval = approve(o, payment);
  assert.equal(approval.invoiceHash, invoice.hash);
  assert.equal(approval.ticketHash, ticket.hash);
  const decision = requireCapture(o, payment);
  assert.equal(decision.code, 'READY_TO_CAPTURE');
  assert.equal(decision.amountCents, 970000);
  assert.equal(decision.captureKey, approval.captureKey);
  assert.equal(payment.amountCapturable - decision.amountCents, 80000);
  assert.equal(settlement(o, payment.id).code, 'APPROVED');
  assert.deepEqual(approve(o, payment), approval);
  assert.equal(o.approvals.length, 1);
});

test('short shipment, altered ticket and reweigh stay separate in the evidence history', () => {
  const o = newOrder();
  const first = submitTicket(o, { ticket: 'WH-901' }, keys);
  assert.equal(first.netG, 940000);
  assert.equal(first.verified, true);
  assert.equal(evaluate(o, payment).code, 'OUTSIDE_TERMS');
  assert.throws(() => reviseInvoice(o), { code: 'OUTSIDE_TERMS' });
  assert.throws(() => approve(o, payment), { code: 'OUTSIDE_TERMS' });
  const altered = submitTicket(o, { tamper: true }, keys);
  assert.equal(altered.verified, false);
  assert.equal(evaluate(o, payment).code, 'INVALID_EVIDENCE');
  const last = submitTicket(o, { reason: 'Second inspection' }, keys);
  assert.equal(o.tickets.length, 3);
  assert.equal(last.supersedes, altered.hash);
  assert.equal(last.reason, 'Second inspection');
  assert.equal(evaluate(o, payment).code, 'CORRECT_INVOICE');
  assert.throws(() => submitTicket(o, {}, keys), { code: 'DUPLICATE_TICKET' });
});

test('inclusive gram boundaries apply before any invoice adjustment', () => {
  for (const mass of [949999, 950000, 1050000, 1050001]) {
    const o = newOrder();
    submitTicket(o, { grossG: mass + 70000 }, keys);
    const expected = mass === 950000 || mass === 1050000 ? 'CORRECT_INVOICE' : 'OUTSIDE_TERMS';
    assert.equal(evaluate(o, payment).code, expected);
    if (expected === 'CORRECT_INVOICE') {
      reviseInvoice(o);
      approve(o, payment);
      assert.equal(requireCapture(o, payment).amountCents, mass);
    }
  }
});

test('decimal and unsafe arithmetic never silently rounds', () => {
  assert.equal(priceInCents(1200, 1000), 1200);
  assert.equal(priceInCents(1001, 999), null);
  assert.equal(priceInCents(1000.01, 1000), null);
  assert.equal(priceInCents(Number.MAX_SAFE_INTEGER, 1000), null);
  assert.equal(priceInCents(1000, -1000), null);
});

test('invalid tare, gross, seal and input types cannot establish eligibility', () => {
  for (const fields of [{ tareG: -1 }, { tareG: 1040000 }, { tareG: 1040001 },
    { grossG: 10000001 }, { seal: 'SEAL-99' }]) {
    const o = newOrder();
    assert.equal(submitTicket(o, fields, keys).verified, false);
    assert.throws(() => approve(o, payment), { code: 'INVALID_EVIDENCE' });
  }
  for (const grossG of [null, '1040000', 0.5, Infinity, NaN]) {
    assert.throws(() => submitTicket(newOrder(), { grossG }, keys), { code: 'INVALID_EVIDENCE' });
  }
});

test('enrollment, signature and time restrictions remain binding after serialization', () => {
  const o = JSON.parse(JSON.stringify(approved()));
  const freshKeys = warehouseKeys(dir);
  assert.equal(verifyTicket(o, o.ticket, freshKeys), true);
  assert.equal(JSON.stringify(o).includes('PRIVATE KEY'), false);
  assert.equal(requireCapture(o, payment).amountCents, 970000);
  for (const changed of [{ revoked: true }, { scaleId: 'replacement' }, { validUntil: now },
    { publicKey: warehouseKeys(join(dir, 'other')).publicKey }]) {
    assert.equal(verifyTicket(o, o.ticket, { ...keys, ...changed }), false);
  }
  assert.equal(verifyTicket(o, o.ticket, keys, now + 86401000), false);
  assert.equal(verifyTicket(newOrder('other'), o.ticket, keys), false);
  for (const changed of [{ netG: 940000 }, { signature: 'invalid' }, { payload: o.ticket.payload + ' ' }]) {
    const modified = { ...o, ticket: { ...o.ticket, ...changed } };
    assert.equal(verifyTicket(o, modified.ticket, keys), false);
    assert.throws(() => requireCapture(modified, payment), { code: 'INVALID_EVIDENCE' });
  }
});

test('reweigh revokes approval even when the resulting net mass is unchanged', () => {
  const o = approved();
  const old = o.approval;
  submitTicket(o, { ticket: 'WH-903', grossG: 1050000, tareG: 80000 }, keys);
  assert.equal(o.approval, null);
  assert.equal(o.approvals[0].decisionHash, old.decisionHash);
  assert.throws(() => requireCapture(o, payment), { code: 'AWAITING_APPROVAL' });
  assert.notEqual(approve(o, payment).decisionHash, old.decisionHash);
});

test('unexpected changes to commercial records block capture and release', () => {
  for (const mutate of [
    o => { o.terms.rateCents++; }, o => { o.seal = 'other'; }, o => { o.invoice.grams++; },
    o => { o.invoice.currency = 'eur'; }, o => { o.invoice.revision = 'C'; },
    o => { o.approval.amountCents++; }, o => { o.approval.captureKey = 'replacement'; }
  ]) {
    const o = approved();
    mutate(o);
    assert.throws(() => requireCapture(o, payment));
    assert.notEqual(settlement(o, payment.id).code, 'APPROVED');
  }
});

test('approval requires matching authorization, currency, payment and safe deadline', () => {
  const o = approved();
  for (const changed of [
    { currency: 'inr' }, { amountCapturable: 969999 }, { amountCapturable: 1050001 },
    { status: 'canceled' }, { status: 'succeeded' }, { captureBefore: null },
    { captureBefore: 0 }, { captureBefore: Math.floor(now / 1000) + 900 }
  ]) {
    assert.throws(() => requireCapture(o, { ...payment, ...changed }, now), { code: 'REAUTHORIZE' });
  }
  assert.throws(() => requireCapture(o, { ...payment, id: 'pi_2' }), { code: 'AWAITING_APPROVAL' });
  assert.equal(settlement(o, 'pi_2').code, 'AWAITING_APPROVAL');
});
