import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
const hash = text => createHash('sha256').update(text).digest('hex');
const digest = values => hash(JSON.stringify(values));
const iso = ms => new Date(ms).toISOString();
const integer = Number.isSafeInteger;
function fail(code) { throw Object.assign(new Error(code), { code }); }

// The private key belongs to the local scale simulator. Only pass its public
// configuration to verification, never the key material supplied on a ticket.
export function warehouseKeys(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'warehouse-key.json');
  if (!existsSync(path)) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const now = Date.now();
    writeFileSync(path, JSON.stringify({
      keyId: 'fw04_v2', forwarderId: 'warehouse_04', scaleId: 'bay_04_a',
      validFrom: now - 60_000, validUntil: now + 365 * DAY, revoked: false,
      publicKey, privateKey
    }), { flag: 'wx', mode: 0o600 });
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

function termsHash({ id, po, sku, lot, seal, terms: t, product, buyer, exporter, standard }) {
  const fields = [id, po, sku, lot, seal, t.revision, t.minG, t.maxG, t.rateCents,
    t.capCents, t.currency, t.basis, t.forwarderId, t.clause];
  // Previously signed PO-1047 records predate party fields. Preserve their original digest.
  if ([product, buyer, exporter, standard].some(value => value !== undefined))
    fields.push(product, buyer, exporter, standard);
  return digest(fields);
}

function invoiceHash({ revision, grams, totalCents, currency, rateCents }) {
  return digest([revision, grams, totalCents, currency, rateCents]);
}

function invoiceFor(revision, grams, totalCents, terms) {
  const row = { revision, grams, totalCents, currency: terms.currency, rateCents: terms.rateCents };
  return { ...row, hash: invoiceHash(row) };
}

const standardOrder = {
  po: 'PO-1047', sku: 'JER-220', lot: 'LOT-9', seal: 'SEAL-21',
  product: 'Cotton jersey', buyer: 'New York Apparel', exporter: 'Tiruppur Mills',
  minG: 950000, maxG: 1050000, rateCents: 1000, invoiceG: 1040000
};
const massLimit = 10_000_000;
const kg = grams => (grams / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });

function reference(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(value.trim()))
    fail('INVALID_ORDER_REFERENCE');
  return value.trim().toUpperCase();
}

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100
    || /[\p{Cc}\p{Cf}<>]/u.test(value)) fail('INVALID_ORDER_NAME');
  return value.trim();
}

export function newOrder(id = 'ship_1047', fields = {}) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)
    || Object.keys(fields).some(key => !Object.hasOwn(standardOrder, key))) fail('INVALID_ORDER_FIELDS');
  const standard = Object.keys(fields).length === 0;
  const input = standard ? standardOrder : fields;
  const product = label(input.product), buyer = label(input.buyer), exporter = label(input.exporter);
  const { minG, maxG, rateCents, invoiceG } = input;
  if (![minG, maxG, invoiceG].every(g => integer(g) && g > 0 && g <= massLimit) || minG > maxG)
    fail('INVALID_ORDER_WEIGHT');
  if (!integer(rateCents) || rateCents < 1) fail('INVALID_ORDER_RATE');
  // Reject ambiguous fractions of a cent before the buyer grants consent.
  const amounts = [minG, maxG, invoiceG].map(g => priceInCents(g, rateCents));
  if (amounts.some(v => v === null)) fail('ORDER_REQUIRES_WHOLE_CENTS');
  if (amounts.some(v => v < 50 || v > 99_999_999)) fail('ORDER_AMOUNT_OUT_OF_RANGE');
  const [, capCents, invoiceCents] = amounts;
  const rate = (rateCents / 100).toLocaleString('en-US', { minimumFractionDigits: rateCents % 100 ? 2 : 0 });
  const terms = {
    revision: 1, minG, maxG, rateCents, capCents,
    currency: 'usd', basis: 'net', forwarderId: 'warehouse_04',
    clause: `${product} at USD ${rate} per net kg, ${kg(minG)} to ${kg(maxG)} kg inclusive. Exclude packaging. The rate includes any applicable tax.`
  };
  const invoice = invoiceFor('A', invoiceG, invoiceCents, terms);
  const order = {
    id, standard, product, buyer, exporter, po: reference(input.po), sku: reference(input.sku),
    lot: reference(input.lot), seal: reference(input.seal),
    terms, ticket: null, tickets: [], invoice, invoices: [invoice], approval: null, approvals: []
  };
  terms.hash = termsHash(order);
  return order;
}

function validMass({ grossG, tareG, netG }) {
  return Number.isSafeInteger(grossG) && Number.isSafeInteger(tareG)
    && grossG <= massLimit && tareG >= 0 && tareG < grossG && netG === grossG - tareG;
}

function validContext(order, record, now) {
  const observed = Date.parse(record.observedAt);
  return record.order === order.po && record.shipmentId === order.id
    && record.revision === order.terms.revision && record.termsHash === order.terms.hash
    && record.sku === order.sku && record.lot === order.lot && record.seal === order.seal
    && record.forwarderId === order.terms.forwarderId && validMass(record)
    && observed >= now - DAY && observed <= now + 60_000;
}

// Verify the stored UTF-8 bytes, then cross-check all denormalized values.
// Neither a payload-provided key nor a previously stored verified flag suffices.
export function verifyTicket(order, ticket, keys, now = Date.now()) {
  if (!ticket || !ticket.verified || !keys || keys.revoked !== false) return false;
  try {
    const { payload, signature } = ticket;
    if (!verify(null, Buffer.from(payload), keys.publicKey, Buffer.from(signature, 'base64'))) return false;
    const data = JSON.parse(payload);
    const observed = Date.parse(data.observedAt);
    return hash(payload) === ticket.hash && termsHash(order) === order.terms.hash
      && keys.keyId === data.keyId && keys.forwarderId === data.forwarderId
      && keys.scaleId === data.scaleId && keys.validFrom <= observed && observed < keys.validUntil
      && keys.validFrom <= now && now < keys.validUntil && validContext(order, data, now)
      && Object.keys(data).every(key => data[key] === ticket[key]);
  } catch {
    return false;
  }
}

export function submitTicket(order, input, keys, now = Date.now()) {
  if (order.standard === false && (input.grossG === undefined || input.tareG === undefined))
    fail('WEIGHT_READINGS_REQUIRED');
  const ticket = input.ticket ?? (order.standard === false ? 'WH-' + (order.tickets.length + 1) : 'WH-902');
  const grossG = input.grossG === undefined ? (ticket === 'WH-901' ? 1010000 : 1040000) : input.grossG;
  const tareG = input.tareG === undefined ? 70000 : input.tareG;
  const reason = input.reason ?? (order.ticket ? 'Reweigh after warehouse review' : 'Initial weighing');
  const seal = input.seal ?? order.seal;
  if (typeof ticket !== 'string' || !/^[A-Z0-9_-]{1,40}$/.test(ticket)
    || typeof seal !== 'string' || !/^[A-Z0-9_-]{1,40}$/.test(seal)
    || typeof reason !== 'string' || !reason.trim() || reason.length > 200
    || !Number.isSafeInteger(grossG) || !Number.isSafeInteger(tareG)) fail('INVALID_EVIDENCE');
  if (order.tickets.some(t => t.verified && t.ticket === ticket) && !input.tamper) fail('DUPLICATE_TICKET');
  // Pin the simulator's public registration on this shipment so a persisted
  // order can be independently checked again after a process restart.
  const { publicKey, forwarderId, scaleId, keyId, validFrom, validUntil, revoked } = keys;
  order.enrollment ??= { publicKey, forwarderId, scaleId, keyId, validFrom, validUntil, revoked };
  const record = {
    ticket, order: order.po, shipmentId: order.id, revision: order.terms.revision,
    termsHash: order.terms.hash, sku: order.sku, lot: order.lot, seal,
    grossG, tareG, netG: grossG - tareG, observedAt: iso(now), forwarderId: keys.forwarderId,
    scaleId: keys.scaleId, keyId: keys.keyId, nonce: randomUUID(),
    supersedes: order.ticket?.hash ?? null, reason
  };
  const signature = sign(null, Buffer.from(JSON.stringify(record)), keys.privateKey).toString('base64');
  if (input.tamper) {
    record.grossG += 1000;
    record.netG += 1000;
  }
  const payload = JSON.stringify(record);
  const row = { ...record, payload, signature, hash: hash(payload), verified: true };
  row.verified = verifyTicket(order, row, keys, now) && verifyTicket(order, row, order.enrollment, now);
  row.code = !row.verified ? 'INVALID_EVIDENCE'
    : row.netG < order.terms.minG || row.netG > order.terms.maxG ? 'OUTSIDE_TERMS' : 'VERIFIED';
  order.tickets.push(row);
  order.ticket = row;
  order.approval = null;
  return row;
}

export function priceInCents(netG, rateCents) {
  if (!integer(netG) || !integer(rateCents) || netG <= 0 || rateCents <= 0) return null;
  const numerator = netG * rateCents;
  return integer(numerator) && numerator % 1000 === 0 ? numerator / 1000 : null;
}

// Payment-independent checks also run when a success event arrives. The
// available balance at that point is zero, and the deadline no longer applies.
export function settlement(order, paymentId, now = Date.now()) {
  const { terms, ticket, invoice } = order;
  const result = { amountCents: null, correctionCents: null, decisionHash: null };
  const stop = code => ({ ...result, code });
  if (!ticket) return stop('AWAITING_EVIDENCE');
  if (!verifyTicket(order, ticket, order.enrollment, now) || terms.basis !== 'net') return stop('INVALID_EVIDENCE');
  if (ticket.netG < terms.minG || ticket.netG > terms.maxG) return stop('OUTSIDE_TERMS');
  const amount = priceInCents(ticket.netG, terms.rateCents);
  if (amount === null || amount > terms.capCents) return stop('OUTSIDE_TERMS');
  result.amountCents = amount;
  result.correctionCents = invoice.totalCents - amount;
  if (invoice.grams !== ticket.netG || invoice.totalCents !== amount
    || invoice.currency !== terms.currency || invoice.rateCents !== terms.rateCents
    || invoice.hash !== invoiceHash(invoice)) return stop('CORRECT_INVOICE');
  result.decisionHash = digest([terms.hash, ticket.hash, invoice.hash, paymentId, amount]);
  const a = order.approval;
  if (!a || a.paymentId !== paymentId || a.amountCents !== amount || a.decisionHash !== result.decisionHash
    || a.ticketHash !== ticket.hash || a.invoiceHash !== invoice.hash || a.termsHash !== terms.hash
    || a.revision !== invoice.revision || a.captureKey !== 'capture-' + result.decisionHash)
    return stop('AWAITING_APPROVAL');
  return stop('APPROVED');
}

export function evaluate(order, payment, now = Date.now()) {
  const result = settlement(order, payment?.id, now);
  if (!['AWAITING_APPROVAL', 'APPROVED'].includes(result.code)) return result;
  if (!payment?.id || payment.currency !== order.terms.currency || payment.status !== 'requires_capture'
    || !integer(payment.amountCapturable) || payment.amountCapturable !== order.terms.capCents
    || payment.amountCapturable < result.amountCents || !Number.isSafeInteger(payment.captureBefore)
    || payment.captureBefore <= now / 1000 + 15 * 60)
    return { ...result, code: 'REAUTHORIZE' };
  if (result.code === 'APPROVED') return { ...result, code: 'READY_TO_CAPTURE', captureKey: order.approval.captureKey };
  return result;
}

export function reviseInvoice(order, now = Date.now()) {
  const result = settlement(order, null, now);
  if (result.code !== 'CORRECT_INVOICE') fail(result.code);
  const index = order.invoices.length;
  const revision = index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  order.invoice = invoiceFor(revision, order.ticket.netG, result.amountCents, order.terms);
  order.invoices.push(order.invoice);
  order.approval = null;
  return order.invoice;
}

export function approve(order, payment, now = Date.now()) {
  const result = evaluate(order, payment, now);
  if (result.code === 'READY_TO_CAPTURE') return order.approval;
  if (result.code !== 'AWAITING_APPROVAL') fail(result.code);
  order.approval = {
    actor: 'exporter', approvedAt: iso(now), paymentId: payment.id, amountCents: result.amountCents,
    revision: order.invoice.revision, termsHash: order.terms.hash, invoiceHash: order.invoice.hash,
    ticketHash: order.ticket.hash, decisionHash: result.decisionHash, captureKey: 'capture-' + result.decisionHash
  };
  order.approvals.push(order.approval);
  return order.approval;
}

export function requireCapture(order, payment, now = Date.now()) {
  const result = evaluate(order, payment, now);
  if (result.code !== 'READY_TO_CAPTURE') fail(result.code);
  return result;
}
