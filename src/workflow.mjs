import { randomUUID } from 'node:crypto'
import { Ledger } from './ledger.mjs'
import { integrationLabel, validateSession, validateIntent } from './stripe.mjs'
import { newOrder, warehouseKeys, submitTicket, verifyTicket, reviseInvoice,
  approve, settlement, evaluate, requireCapture } from './policy.mjs'
import { review } from './review.mjs'
import { verify } from './verify.mjs'
import { rehearsal } from './rehearsal.mjs'
import { newUsage, deliver } from './meter.mjs'

const now = () => new Date().toISOString()
const emptyPayment = () => ({id:null, currency:'usd',status:'none',amountCapturable:0,amountReceived:0,captureBefore:null})
function must(ok, code, message) {
  if (!ok) throw Object.assign(Error(message ?? code), {code,client:true})
}
export function initial(merchant, mode, fields) {
  return {merchant,mode, order:newOrder('ship_'+randomUUID(),fields),consentAt:null,consentHash:null,
    attempt:0,sessionId:null,checkoutUrl:null,payment:emptyPayment(),instruction:null,
    exception:null,release:null,pickedUpAt:null,usage:null}
}
export function summary(s) {
  const {id,po,sku,lot,seal,terms,approval,ticket} = s.order
  return {id,po,sku,lot,seal,product:s.order.product,rateCents:terms.rateCents,minG:terms.minG,maxG:terms.maxG,capCents:terms.capCents,attempt:s.attempt,integrationLabel:s.integrationLabel,
    sessionId:s.sessionId,paymentId:s.payment.id,approvedCents:approval?.amountCents,
    netG:ticket?.netG,released:!!s.release && !s.exception && s.release.amountCents===approval?.amountCents}
}

export async function workflow({dir,mode,stripe,meterToken,customerId,fetchImpl,onchange}) {
  const local = mode==='rehearsal'
  const merchant = local?'local':await stripe.accountId()
  const metering = !!(!local && meterToken && customerId)
  const keys = () => warehouseKeys(dir)
  keys()
  const db = new Ledger(dir,mode)
  const client = s => local ? rehearsal(s) : stripe
  const save = (...args) => { db.save(...args); onchange?.(db.version, db.current) }
  function seed(fields) {
    const s=initial(merchant,mode,fields)
    save(s,fields?'Operator':'System','Order opened',s.order.po+' · '+s.order.product+' · Invoice A received · '+(local?'Simulated payments':'Stripe sandbox'))
    return s
  }
  if (!db.current) seed()
  must(merchant===db.current.merchant,'MERCHANT_MISMATCH','Stored shipment belongs to a different account.')
  function state() {
    const s=structuredClone(db.current)
    const d = s.instruction ? settlement(s.order,s.payment.id,Date.parse(s.instruction.requestedAt)) : evaluate(s.order,s.payment)
    return {...s,version:db.version,stripeConfigured:!local,metronomeConfigured:metering,
      decision:d,review:review(s),audit:db.history(s.order.id)}
  }
  function validateWeight(s) {
    must(s.consentHash===s.order.terms.hash && verifyTicket(s.order,s.order.ticket,keys()),'INVALID_EVIDENCE')
  }
  async function reconcile(s) {
    must(s.sessionId,'NO_SESSION')
    const api = client(s)
    const cs = await api.session(s.sessionId)
    validateSession(cs,summary(s))
    if (cs.status!=='complete') {
      s.payment.status=cs.status==='expired'?'canceled':'open'
      if (cs.status==='expired') s.checkoutUrl=null
      return
    }
    s.checkoutUrl=null
    s.taxAtCheckoutCents=cs.total_details?.amount_tax ?? null
    s.payment.id=cs.payment_intent
    const pi=await api.intent(s.payment.id)
    const cutoff=validateIntent(pi,summary(s))
    const p=s.payment
    if (s.release && pi.status!=='succeeded') throw Error('Payment changed after release')
    p.amountCapturable=pi.amount_capturable
    p.amountReceived=pi.amount_received
    if (cutoff) p.captureBefore=cutoff
    if (pi.status==='succeeded') {
      p.status=s.release?'succeeded':'pending'
      if (!s.instruction || s.instruction.amountCents!==p.amountReceived)
        s.exception='Unexpected payment or captured amount'
    } else if (pi.status==='canceled') {
      p.status='canceled'
      s.order.approval=null
      if (s.instruction) s.exception='Authorization canceled during capture'
    } else if (pi.status==='requires_capture') {
      p.status=s.instruction?'rechecking':'requires_capture'
    } else p.status=pi.status==='requires_payment_method'?'failed':'pending'
    return pi
  }
  function clear(s,e,pi) {
    const {order, instruction:i, payment:p}=s
    validateWeight(s)
    const d=settlement(order,p.id)
    must(!s.exception && !s.release && i && i.paymentId===p.id && d.code==='APPROVED' &&
      d.decisionHash===i.decisionHash && d.amountCents===i.amountCents &&
      pi?.status==='succeeded' && pi.amount_received===i.amountCents &&
      e.type==='payment_intent.succeeded' && e.merchant===s.merchant && e.objectId===p.id &&
      e.currency===p.currency && e.received===i.amountCents && e.status==='succeeded',
      'RELEASE_MISMATCH','Payment event does not match the approved instruction')
    p.status='succeeded'
    s.release={id:'REL-'+randomUUID().slice(0,8).toUpperCase(),eventId:e.id,at:now(),amountCents:i.amountCents}
    s.usage=newUsage(s,customerId,s.release.at,metering)
  }
  // Persist a minimal, signed-event projection before acknowledging Stripe. Do not store addresses or card data.
  function receive(event) {
    const o=event.data.object
    const e={merchant,id:event.id,type:event.type,objectId:o.id,received:o.amount_received,
      currency:o.currency,status:o.status,paymentId:o.payment_intent,orderId:o.metadata?.orderId}
    const s=db.current
    if (!['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.expired',
      'payment_intent.amount_capturable_updated','payment_intent.succeeded','payment_intent.canceled',
      'payment_intent.payment_failed','charge.refunded','charge.dispute.created','radar.early_fraud_warning.created'].includes(e.type)) return
    if (![o.id,o.payment_intent].some(id=>id && [s.sessionId,s.payment.id].includes(id)) && e.orderId!==s.order.id) return
    if (!db.receive(e)) save(s,local?'Simulator':'Stripe','Duplicate ignored',e.id)
  }
  function simulatedSuccess(s) {
    return {id:'evt_sim_'+s.payment.id,type:'payment_intent.succeeded',
      data:{object:{id:s.payment.id,status:'succeeded',currency:'usd',amount_received:s.instruction.amountCents}}}
  }
  async function processEvent(e) {
    const s=structuredClone(db.current)
    const actor=local?'Simulator':'Stripe'
    const finish=(name,detail)=>save(s,actor,name,e.type+' · '+e.id+' · '+detail,e)
    const checkout=e.type.startsWith('checkout.')
    const risk=/^(charge|radar)\./.test(e.type)
    if (checkout && e.objectId!==s.sessionId) return finish('Unlinked session ignored',e.objectId)
    if (risk && e.paymentId===s.payment.id) {
      s.exception='Finance review required for '+e.type
      return finish('Payment flagged',s.exception)
    }
    if (!checkout && s.payment.id && e.objectId!==s.payment.id) return finish('Other payment ignored',e.objectId)
    if (!s.sessionId) return
    if (s.release) return finish('Existing clearance retained',s.release.id)
    let pi
    try {
      pi=await reconcile(s)
    } catch(err) {
      if (/unavailable|interrupted|HTTP|Unreadable/.test(err.message)) return // Leave event for retry
      s.exception=err.message
      return finish('Payment review required',s.exception)
    }
    if (!checkout && !pi && s.payment.status==='open') return
    if (!checkout && e.objectId!==s.payment.id) return finish('Other payment ignored',e.objectId)
    if (e.type==='payment_intent.succeeded') {
      try { clear(s,e,pi) }
      catch(err) {
        s.exception ||= err.message
        return finish('Clearance blocked',s.exception)
      }
      return finish('Ready for pickup',s.release.id+' · '+s.release.amountCents+' USD cents · '+s.usage.transactionId)
    }
    return finish('Payment updated',s.payment.status)
  }

  function canOpen(s) {
    must(!s.exception && (['none','canceled'].includes(s.payment.status) || s.release) &&
      !['queued','retry'].includes(s.usage?.status),'ORDER_ACTIVE','Finish the open payment or cancel the hold before starting another order.')
  }
  function activate(s) {
    canOpen(db.current)
    must(s.merchant===merchant && s.mode===mode && s.payment.status==='none','INVALID_DRAFT')
    save(s,'Operator','Order opened',s.order.po+' · Invoice A received')
  }
  async function action(input) {
    const {action:a,version}=input
    must(version===db.version,'STALE_VERSION','Order changed. Review the latest version and try again.')
    const s=structuredClone(db.current)
    const api=client(s),o=s.order,p=s.payment
    if (a==='reset' && local) return seed()
    if (a==='create') {
      canOpen(s)
      must(input.fields && Object.keys(input.fields).length,'MISSING_ORDER_FIELDS')
      return seed(input.fields)
    }
    if (a==='replay' && local && s.release) return receive(simulatedSuccess(s))
    if (a==='retryUsage' && s.usage?.status==='retry') return usage(true)
    if (a==='refresh') {
      await reconcile(s)
      return save(s,'Operator','Payment checked',p.status+' · '+(p.id || s.sessionId))
    }
    must(!s.exception,'REVIEW_REQUIRED')
    if (a==='pickup') {
      must(s.release && !s.pickedUpAt,'ON_HOLD')
      await reconcile(s)
      must(!s.exception && p.status==='succeeded','ON_HOLD')
      s.pickedUpAt=now()
      return save(s,'Dispatch','Handover recorded',s.release.id+' · '+o.seal)
    }
    must(!s.release,'ALREADY_CLEARED')
    if (a==='capture') {
      must(o.approval && (!s.instruction || p.status==='rechecking'),'APPROVAL_REQUIRED')
      const pi=await reconcile(s)
      if (pi?.status!=='requires_capture') {
        save(s,'System','Capture withheld',p.status)
        return
      }
      validateWeight(s)
      const d=requireCapture(o,{...p,status:pi.status})
      if (!s.instruction) {
        s.instruction={paymentId:p.id,amountCents:d.amountCents,decisionHash:d.decisionHash,
          captureKey:d.captureKey,requestedAt:now()}
      } else must(d.decisionHash===s.instruction.decisionHash &&
        Date.now()-Date.parse(s.instruction.requestedAt)<86400000,'RETRY_REVIEW')
      p.status='pending'
      save(s,'Exporter','Capture requested',d.amountCents+' USD cents · '+d.decisionHash)
      try {
        const result=await api.capture(p.id,d.amountCents,d.captureKey)
        validateIntent(result,summary(s))
        p.amountReceived=result.amount_received
        p.amountCapturable=result.amount_capturable
        if (result.status==='succeeded' && p.amountReceived!==d.amountCents) s.exception='Capture amount mismatch'
        return save(s,'Payments','Awaiting success event',p.id)
      } catch {
        p.status='rechecking'
        return save(s,'Payments','Uncertain capture','Recheck the linked PaymentIntent before retrying.')
      }
    }
    must(!s.instruction,'CAPTURE_LOCKED')
    if (a==='accept') {
      must(['none','canceled','creating'].includes(p.status),'ACTIVE_ATTEMPT')
      if (p.status!=='creating') {
        s.consentAt=now()
        s.consentHash=o.terms.hash
        s.integrationLabel=integrationLabel()
        s.sessionId=null
        s.taxAtCheckoutCents=null
        o.approval=null
        s.attempt++
        s.payment={...emptyPayment(),status:'creating'}
        save(s,'Buyer','Terms accepted','Revision 1 · '+s.consentHash+' · Attempt '+s.attempt)
      }
      must(Date.now()-Date.parse(s.consentAt)<86400000,'CHECKOUT_REVIEW')
      const cs=await client(s).checkout(summary(s))
      s.sessionId=cs.id
      s.checkoutUrl=cs.url
      s.payment.status='open'
      save(s,'Payments','Checkout created',cs.id)
      if (local) {
        await reconcile(s)
        save(s,'Simulator','Hold authorized',o.terms.capCents+' USD cents · '+s.payment.id)
      }
      return
    }
    if (a==='cancel') {
      await reconcile(s)
      if (p.status==='open') await api.expire(s.sessionId,'expire-'+s.sessionId)
      else {
        must(p.status==='requires_capture','NOT_CANCELABLE')
        await api.cancel(p.id,'cancel-'+p.id)
      }
      s.checkoutUrl=null
      o.approval=null
      p.status='canceled'
      p.amountCapturable=0
      return save(s,'Buyer','Attempt canceled',p.id || s.sessionId)
    }
    must(p.status==='requires_capture','HOLD_REQUIRED')
    if (a==='ticket') {
      const ticket=submitTicket(o,input,keys())
      s.trackerRevision=o.terms.revision+o.tickets.length-1
      save(s,'Forwarder',ticket.ticket+' · '+ticket.code,ticket.reason+' · '+ticket.netG+' g · '+ticket.hash)
      return save(s,'Document review',review(s).finding,review(s).invoice)
    }
    if (a==='revise') {
      validateWeight(s)
      const i=reviseInvoice(o)
      return save(s,'Exporter','Invoice '+i.revision+' saved',i.totalCents+' USD cents · '+i.hash)
    }
    if (a==='approve') {
      validateWeight(s)
      const approved=approve(o,p)
      return save(s,'Exporter','Invoice '+approved.revision+' approved',approved.amountCents+' USD cents · '+approved.decisionHash)
    }
    must(false,'ACTION_UNAVAILABLE')
  }
  async function usage(force=false) {
    const s=structuredClone(db.current), job=s.usage
    if (!metering || !job || job.customerId!==customerId || !['queued','retry'].includes(job.status)) return
    if (force || !job.nextAttempt || job.nextAttempt<=Date.now()) {
      await deliver(job,meterToken,fetchImpl)
      save(s,'Metronome','Usage '+job.status,job.transactionId+' · Attempt '+job.attempts)
    }
  }
  async function tick() {
    const s=db.current
    if (local && s.instruction && !s.release && !s.exception && Date.now()-Date.parse(s.instruction.requestedAt)>900)
      receive(simulatedSuccess(s))
    for (const event of db.pending(merchant)) await processEvent(event)
    await usage()
  }
  return {db,state,action,tick,receive,canOpen,activate,check:()=>verify(client(db.current),summary(db.current))}
}
