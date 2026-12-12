import { validateSession, validateIntent } from './stripe.mjs'

const usd = cents => (cents / 100).toLocaleString('en-US', {
  style: 'currency', currency: 'USD',
})
const mask = id => id.split('_')[0] + '_…' + id.slice(-7)
const gramsPerKg = 1000

// Deliberately limited to GET capabilities. No capture, webhook replay, pickup
// transition, or fee submission is ever issued as a result of this check.
export async function verify(reader, order) {
  const checks = []
  const result = (status, message) => ({ status, checks, message })
  const pending = detail => result('pending', detail)
  const pass = (name, detail) => checks.push({name, ok: true, detail})
  const stop = (name, detail) => {
    checks.push({name, ok: false, detail})
    return result('stop', detail)
  }
  if (!reader) return pending('Connect the exporter sandbox to run verification.')
  if (!order?.sessionId) return pending('Waiting for a saved Checkout Session.')
  let stage = 'Checkout Session'
  try {
    const cs = await reader.session(order.sessionId)
    validateSession(cs, order)
    if (cs.status !== 'complete') {
      if (order.released) return stop(stage, 'Pickup clearance exists without a complete Checkout Session.')
      return pending('Checkout is ' + cs.status + '.')
    }
    pass(stage, mask(cs.id) + ' · ' + usd(cs.amount_total) + ' · ' + order.po)
    if (!order.paymentId) return pending('Waiting for the local payment reference.')

    stage = 'PaymentIntent'
    const pi = await reader.intent(cs.payment_intent)
    validateIntent(pi, order)
    if (pi.status !== 'succeeded') {
      if (order.released) return stop(stage, 'Pickup clearance exists without a successful payment.')
      if (pi.status === 'requires_capture') pass(stage, mask(pi.id) + ' · ' + usd(pi.amount_capturable) + ' on hold')
      return pending('Payment status is ' + pi.status + '.')
    }
    if (!Number.isSafeInteger(order.approvedCents) || pi.amount_received !== order.approvedCents) {
      return stop(stage, usd(pi.amount_received) + ' received without a matching approval. Refer to finance.')
    }
    pass(stage, mask(pi.id) + ' · ' + usd(pi.amount_received) + ' received · no remaining hold')
    stage = 'Card charge'
    const charge = pi.latest_charge
    pass(stage, mask(charge.id) + ' · ' + usd(charge.amount_captured) + ' captured · no refund or dispute')

    // Recompute from saved terms independently of the capture worker.
    const {minG=950000,maxG=1050000,rateCents=1000}=order
    stage = 'Net weight'
    if (!Number.isSafeInteger(order.netG) || order.netG < minG || order.netG > maxG ||
      order.netG * rateCents !== order.approvedCents * gramsPerKg || order.capCents * gramsPerKg !== maxG * rateCents) {
      return stop(stage, 'The approved charge does not match '+order.po+' at '+usd(rateCents)+' per net kg.')
    }
    pass(stage, (order.netG / gramsPerKg) + ' kg × '+usd(rateCents)+' per net kg')
    stage = 'Warehouse clearance'
    if (cs.payment_status !== 'paid') return pending('Waiting for the Checkout payment status to update.')
    if (order.released !== true) return pending('Payment matches. Awaiting local clearance from the signed success event.')
    pass(stage, 'A matching release is recorded.')
    return result('verified', 'Checkout, payment, charge and local clearance agree.')
  } catch (error) {
    return stop(stage, error.message)
  }
}
