import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'

// Direct merchant only. One sandbox key, merchant and endpoint secret form a unit.
export const API_VERSION = '2026-11-18.endive'
const sessionId = /^cs_test_[a-zA-Z0-9_-]+$/
const intentId = /^pi_[a-zA-Z0-9_-]+$/
const validString = value => typeof value === 'string' && !!value.trim()
const positiveInt = n => Number.isSafeInteger(n) && n > 0

function check(ok, message) {
  if (!ok) throw new Error(message)
}

export function integrationLabel() {
  return 'packpay_' + Array.from({length: 8}, () => String.fromCharCode(97 + randomInt(26))).join('')
}

function references({id, po, sku, lot, seal}) {
  check([id, po, sku, lot, seal].every(validString), 'Missing shipment reference')
  return { orderId: id, po, sku, lot, seal }
}

function validateRefs(record, order) {
  check(record?.livemode === false && record.currency === 'usd', 'Expected sandbox USD object')
  check(positiveInt(order.capCents), 'Missing authorized ceiling')
  for (const [k,v] of Object.entries(references(order))) {
    check(record.metadata?.[k] === v, 'Shipment reference mismatch on ' + k)
  }
}

function fullUSAddress(address) {
  return address?.country === 'US' &&
    ['line1','city','state','postal_code'].every(k => validString(address[k]))
}

// Only complete sessions can bind an authorization. The redirects are never proof.
export function validateSession(cs, order) {
  validateRefs(cs, order)
  check(cs.object === 'checkout.session' && sessionId.test(cs.id) &&
    (!order.sessionId || order.sessionId === cs.id), 'Checkout Session mismatch')
  check(cs.mode === 'payment' && cs.client_reference_id === order.id &&
    cs.amount_total === order.capCents, 'Checkout amount or reference mismatch')
  check(['open','complete','expired'].includes(cs.status), 'Unexpected Checkout status')
  if (order.paymentId) check(cs.payment_intent === order.paymentId, 'Checkout links to a different payment')
  if (cs.status !== 'complete') return
  check(intentId.test(cs.payment_intent), 'Missing payment reference')
  const customer = cs.customer_details
  const shipping = cs.collected_information?.shipping_details ?? cs.shipping_details
  check(validString(customer?.individual_name ?? customer?.name) && fullUSAddress(customer?.address),
    'Missing buyer name or US billing address')
  check(validString(shipping?.name) && fullUSAddress(shipping?.address),
    'Missing recipient name or US delivery address')
}

// Validate the provider snapshot, including the expanded charge, independently
// of commercial policy. The caller checks the deadline and approved cents.
export function validateIntent(pi, order) {
  validateRefs(pi, order)
  check(pi.object === 'payment_intent' && intentId.test(pi.id) &&
    order.paymentId === pi.id, 'PaymentIntent mismatch')
  check(pi.capture_method === 'manual' && pi.amount === order.capCents,
    'Payment is not the expected manual authorization')
  if (!['requires_capture','succeeded'].includes(pi.status)) return null
  const ch = pi.latest_charge
  check(ch?.object === 'charge' && /^ch_[a-zA-Z0-9_-]+$/.test(ch.id) &&
    ch.payment_intent === pi.id && ch.livemode === false && ch.currency === 'usd' &&
    ch.paid === true && ch.payment_method_details?.type === 'card', 'Expected a linked sandbox card charge')
  check(ch.refunded === false && ch.amount_refunded === 0 && ch.disputed === false,
    'Refund or dispute requires finance review')
  if (pi.status === 'succeeded') {
    check(ch.captured === true && positiveInt(pi.amount_received) &&
      pi.amount_received <= order.capCents && pi.amount_capturable === 0 &&
      ch.amount_captured === pi.amount_received, 'Captured charge and payment disagree')
    return null
  }
  check(ch.captured === false && ch.amount_captured === 0 &&
    pi.amount_capturable === order.capCents && pi.amount_received === 0,
    'Full authorization is unavailable')
  const deadline = ch.payment_method_details.card?.capture_before
  check(positiveInt(deadline), 'Card authorization deadline unavailable')
  return deadline
}

// A timestamp check limits replay. The durable inbox enforces event uniqueness.
export function verifyEvent(raw, header, secret, account) {
  check(Buffer.isBuffer(raw) && typeof header === 'string' && /^whsec_\S+$/.test(secret),
    'Missing webhook signature or signing secret')
  const parts = header.split(',').map(s => s.trim())
  const times = parts.filter(p => p.startsWith('t='))
  check(times.length === 1 && /^t=\d+$/.test(times[0]), 'Invalid webhook timestamp')
  const timestamp = times[0].slice(2)
  check(Math.abs(Math.floor(Date.now()/1000) - Number(timestamp)) <= 300, 'Stale webhook timestamp')
  const digest = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest()
  check(parts.some(p => /^v1=[0-9a-f]{64}$/i.test(p) &&
    timingSafeEqual(digest, Buffer.from(p.slice(3), 'hex'))), 'Invalid webhook signature')
  let event
  try { event = JSON.parse(raw.toString('utf8')) }
  catch { throw new Error('Invalid webhook body') }
  check(event?.object === 'event' && /^evt_[a-zA-Z0-9_-]+$/.test(event.id) &&
    event.livemode === false && validString(event.type) && event.data?.object &&
    event.data.object.livemode !== true, 'Expected sandbox snapshot event')
  check(event.account == null || (account && event.account === account), 'Unexpected webhook account')
  return event
}

function checkoutForm(order, appUrl) {
  const { origin, protocol, hostname } = new URL(appUrl)
  check(protocol === 'https:' || (protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(hostname)),
    'Invalid Checkout return URL')
  check(positiveInt(order.capCents) && /^packpay_[a-z]{8}$/.test(order.integrationLabel),
    'Invalid Checkout ceiling or integration label')
  const fields = {
    mode: 'payment',
    integration_identifier: order.integrationLabel,
    client_reference_id: order.id,
    'adaptive_pricing[enabled]': 'false',
    'automatic_tax[enabled]': 'true',
    'line_items[0][price_data][tax_behavior]': 'inclusive',
    'line_items[0][price_data][product_data][tax_code]': 'txcd_30080002',
    'name_collection[individual][enabled]': 'true',
    billing_address_collection: 'required',
    'shipping_address_collection[allowed_countries][0]': 'US',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': order.capCents,
    'line_items[0][price_data][product_data][name]': (order.product || 'Cotton jersey')+' | maximum hold',
    'payment_intent_data[capture_method]': 'manual',
    'payment_intent_data[description]': (order.product || 'Cotton jersey')+' by net kg | ' + order.po,
    success_url: origin + '/?return=success',
    cancel_url: origin + '/?return=cancel',
  }
  for (const [k,v] of Object.entries(references(order))) {
    fields['metadata[' + k + ']'] = v
    fields['payment_intent_data[metadata][' + k + ']'] = v
  }
  return fields
}

export function createStripe({ key, webhookSecret, appUrl, account, fetchImpl = fetch, cli }) {
  if (!cli) check(/^[rs]k_test_[A-Za-z0-9_-]+$/.test(key), 'A Stripe sandbox key is required')
  let merchant = account

  async function request(path, expectedType, fields, idempotencyKey) {
    const headers = { 'Stripe-Version': API_VERSION }
    if (!cli) headers.Authorization='Bearer '+key
    const options = { headers, method: fields ? 'POST' : 'GET', redirect: 'error' }
    if (fields) {
      check(/^[\w:-]{1,255}$/.test(idempotencyKey ?? ''), 'A stable idempotency key is required')
      headers['Idempotency-Key'] = idempotencyKey
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
      options.body = new URLSearchParams(fields).toString()
    }
    // Never retry a write here. The ledger must first reconcile its outcome.
    for (let attempt = 0; ; attempt++) {
      let response
      try {
        response = await (cli || fetchImpl)('https://api.stripe.com/v1/' + path,
          { ...options, signal: AbortSignal.timeout(12000) })
      } catch {
        if (!fields && !attempt) continue
        throw new Error(fields ? 'Stripe request interrupted. Recheck the original payment.' : 'Stripe unavailable')
      }
      if (!response.ok) {
        if (!fields && !attempt && response.status >= 500) continue
        // Stripe errors can echo bad credentials or addresses. Avoid passing through the body.
        throw new Error('Stripe request failed (HTTP ' + response.status + ')')
      }
      let obj
      try { obj = await response.json() }
      catch { throw new Error('Unreadable Stripe response') }
      check(obj?.object === expectedType && (expectedType === 'account' || obj.livemode === false),
        'Unexpected Stripe object or mode')
      return obj
    }
  }

  async function accountId() {
    const {id} = await request('account', 'account')
    check(/^acct_[a-zA-Z0-9_-]+$/.test(id) && (!merchant || merchant === id), 'Stripe merchant mismatch')
    merchant = id
    return id
  }

  async function checkout(order) {
    check(positiveInt(order.attempt) || validString(order.attempt), 'Missing Checkout attempt')
    const cs = await request('checkout/sessions', 'checkout.session', checkoutForm(order, appUrl),
      'checkout-' + order.id + '-' + order.attempt)
    validateSession(cs, order)
    check(cs.status === 'open' && /^https:\/\/checkout\.stripe\.com\//.test(cs.url),
      'Hosted Checkout URL unavailable')
    return cs
  }

  async function session(id) {
    check(sessionId.test(id), 'Expected a sandbox Checkout Session ID')
    const cs = await request('checkout/sessions/' + id, 'checkout.session')
    check(cs.id === id, 'Checkout Session mismatch')
    return cs
  }

  async function intent(id) {
    check(intentId.test(id), 'Invalid payment ID')
    const pi = await request('payment_intents/' + id + '?expand[]=latest_charge', 'payment_intent')
    check(pi.id === id, 'PaymentIntent mismatch')
    return pi
  }

  async function capture(id, amountCents, captureKey) {
    check(intentId.test(id) && positiveInt(amountCents), 'Invalid payment ID or capture amount')
    const pi = await request('payment_intents/' + id + '/capture', 'payment_intent',
      { amount_to_capture: amountCents, 'expand[]': 'latest_charge' }, captureKey)
    check(pi.id === id, 'Captured payment reference mismatch')
    return pi
  }

  async function cancel(id, cancelKey) {
    const pi = await intent(id)
    check(pi.status === 'requires_capture' && pi.amount_received === 0, 'Only an uncaptured authorization can be canceled')
    const result = await request('payment_intents/' + id + '/cancel', 'payment_intent', {}, cancelKey)
    check(result.id === id && result.status === 'canceled', 'Cancellation unconfirmed')
    return result
  }

  async function expire(id, expireKey) {
    const cs = await session(id)
    check(cs.status === 'open', 'Only open Checkout Sessions can expire')
    const result = await request('checkout/sessions/' + id + '/expire', 'checkout.session', {}, expireKey)
    check(result.id === id && result.status === 'expired', 'Checkout expiration unconfirmed')
    return result
  }

  return Object.freeze({
    accountId, checkout, session, intent, capture, cancel, expire,
    event: (raw, header) => verifyEvent(raw, header, webhookSecret, merchant),
  })
}
