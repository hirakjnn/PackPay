import { setTimeout as wait } from 'node:timers/promises'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'
import { deskCookie } from './access.mjs'

const weight = grams => (grams/1000).toLocaleString('en-US',{maximumFractionDigits:3})+' kg'
const usd = cents => (cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'})
const positive = value => Number.isSafeInteger(value) && value>0
const label = (map,key) => Object.hasOwn(map,key) ? map[key] : null

export function line(area, message) {
  const clock = new Date().toTimeString().slice(0,8)
  console.log(clock+'  '+area.padEnd(10)+'  '+message)
}

// Use only fixed descriptions and numeric amounts from the two local views.
// Order references and raw audit, payment and provider fields can contain private data.
function voice(desk) {
  const decision = label({partial:'partial shipment',final:'revised quantity',reweigh:'a reweigh'},
    desk.call?.resolution) || 'a resolution'
  const status = label({
    starting:'Call requested.',
    pending:'Waiting for the buyer to respond.',
    unanswered:'No answer. Waiting for the buyer.',
    failed:'The call request failed.',
    review:'Call outcome uncertain. Review the call before retrying.',
    response:'Buyer selected '+decision+'. Separate confirmation pending.',
    confirmed:'Buyer confirmed '+decision+'.'
  }, desk.call?.status)
  if (status) return status
  if (!desk.configured) return 'Vapi is not configured. Calls are disabled.'
  return desk.armed ? 'One call enabled for the next verified short weight.' :
    'No call scheduled for this revision.'
}

function payment(s) {
  if (s.exception) return 'Review required. Check the operator desk.'
  if (s.release) return usd(s.release.amountCents)+' verified after the payment event.'
  const p=s.payment
  if (p.status==='requires_capture') return usd(p.amountCapturable)+' authorized.'
  if (s.instruction && p.status==='pending') return usd(s.instruction.amountCents)+' requested. Waiting for the payment event.'
  return label({
    none:'Waiting for authorization.', creating:'Preparing Checkout.', open:'Checkout open.',
    pending:'Waiting for confirmation.', rechecking:'Reviewing the capture result.',
    failed:'Payment failed.', canceled:'Authorization canceled.'
  },p.status) || 'Waiting for verification.'
}

function invoice(s) {
  const d=s.decision
  if (s.order.approval) return 'Vendor approved '+usd(s.order.approval.amountCents)+'.'
  if (d.code==='CORRECT_INVOICE') return 'Discrepancy of '+usd(Math.abs(d.correctionCents))+'. Expected '+usd(d.amountCents)+'.'
  return label({
    OUTSIDE_TERMS:'Weight outside the agreed range.',
    AWAITING_APPROVAL:'Invoice matches the ticket. Waiting for vendor approval.',
    INVALID_EVIDENCE:'Ticket rejected. A new weighing is needed.',
    REAUTHORIZE:'A new authorization is needed.'
  }, d.code)
}

export function reporter() {
  let run, previous={}
  return (s, desk) => {
    const c=desk.current
    // The desk may have switched orders or received another ticket between reads.
    if (s.order.id!==c.id || (s.trackerRevision??s.order.terms.revision)!==c.revision) return
    if (run!==c.id) {
      run=c.id
      previous={}
      line('ORDER',positive(c.orderedG)?weight(c.orderedG)+' ordered.':'Original quantity unavailable.')
    }
    const ready=positive(c.readyG), short=ready && c.readyG<c.orderedG
    const difference=short ? ' '+weight(c.orderedG-c.readyG)+' short.' : ''
    const next={
      QUEUE:'Orders awaiting review - '+desk.queue.length,
      PAYMENT:payment(s),
      WAREHOUSE:ready ? weight(c.readyG)+' verified.'+difference :
        s.order.ticket ? 'Weight could not be verified.' : 'Waiting for a weight ticket.',
      INVOICE:invoice(s),
      VAPI:voice(desk),
      BILLING:label({queued:'Usage queued.',retry:'Usage awaiting retry.',accepted:'Usage accepted by Metronome.',
        simulated:'Usage recorded locally.'},s.usage?.status),
      SHIPMENT:s.pickedUpAt?'Handover recorded.':s.release?'Awaiting pickup.':null
    }
    for (const [area,message] of Object.entries(next)) {
      if (message && message!==previous[area]) line(area,message)
    }
    previous=next
  }
}

async function monitor() {
  const dir=process.env.PACKPAY_HOME || join(process.env.LOCALAPPDATA || homedir(),'PackPay')
  const file=join(dir,'sandbox.env')
  const port=Number(process.env.PORT || (existsSync(file) && parseEnv(readFileSync(file,'utf8')).PORT) || 4243)
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error()
  const origin='http://127.0.0.1:'+port
  const once=process.argv.includes('--once')
  console.log('PackPay  |  Sandbox agent monitor  |  Read only')
  const get=async (path,cookie) => {
    const res=await fetch(origin+path,{headers:cookie?{cookie}:{},redirect:'error',signal:AbortSignal.timeout(5000)})
    if (!res.ok) throw Error()
    return res
  }
  await (await get('/login')).body.cancel()
  // This local session is used only for the two status reads below.
  const cookie=await deskCookie(origin,dir,'sandbox')
  const report=reporter()
  do {
    const [state,desk]=await Promise.all(['/api/state','/api/desk-tools'].map(async path=>(await get(path,cookie)).json()))
    if (state.mode!=='sandbox') throw Error()
    report(state,desk)
    if (once) break
    await wait(1000)
  } while (true)
}

if (import.meta.main) {
  if (!process.argv.includes('--once')) console.log('Changes appear as they arrive. Press Ctrl+C to stop.')
  try { await monitor() }
  catch {
    console.error('Cannot read the sandbox. Start Sandbox.cmd, then open Agent.cmd again.')
    process.exitCode=1
  }
}
