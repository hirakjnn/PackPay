// A read-only view of an already authorized parent. Never copy audit details,
// callback payloads, contact fields or identifiers from linked orders.
const integer = n => Number.isSafeInteger(n) && n >= 0 ? n : null
const kg = n => (n / 1000).toLocaleString('en-US', {maximumFractionDigits:3})+' kg'
const dollars = n => (n / 100).toLocaleString('en-US', {style:'currency',currency:'USD'})+' USD'
const stamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null
const outcomes = {
  pending:'Waiting for buyer confirmation.',
  response:'Response received. Confirmation pending.',
  final:'Revised quantity confirmed.',
  partial:'Partial shipment approved.',
  reweigh:'On hold. Waiting for a new weight ticket.',
  vendor:'Vendor approved. Payment verification pending.',
  ready:'Quantity ready.',
  capture:'Payment verified.',
  pickup:'Pickup confirmed.',
  delivery:'Delivery confirmed.'
}

// Compare successive snapshots rather than counting repeated saved states.
// A captured response is provisional. Only the trusted clearance records collection.
function ledgerEvents(state, rows) {
  const result=[]
  let before={}
  for (const row of rows) {
    const s=row.snapshot
    if (!s || s.order?.id!==state.order.id) continue
    const o=s.order, old=before.order, p=s.payment
    const push=(type,fields={})=>result.push({type,at:row.at,...fields})
    if (!old) push('opened')
    if (p?.status==='requires_capture' && (before.payment?.status!==p.status || before.payment?.id!==p.id))
      push('authorized',{amountCents:p.amountCapturable})
    if (p?.status==='canceled' && before.payment?.status!==p.status) push('canceled')
    if (o.ticket && (!old?.ticket || o.ticket.hash!==old.ticket.hash)) {
      const ticket=o.ticket
      if (ticket.verified) push('ready',{quantityG:ticket.netG,at:ticket.observedAt || row.at})
      else push('invalid')
    }
    if (old?.invoice && old.invoice.revision!==o.invoice?.revision)
      push('revised',{amountCents:o.invoice?.totalCents})
    if (o.approval && (!old?.approval || old.approval.decisionHash!==o.approval.decisionHash))
      push('vendor',{at:o.approval.approvedAt || row.at,amountCents:o.approval.amountCents})
    if (s.release && !before.release)
      push('capture',{at:s.release.at || row.at,amountCents:s.release.amountCents})
    if (s.pickedUpAt && !before.pickedUpAt)
      push('pickup',{at:s.pickedUpAt,quantityG:o.ticket?.verified ? o.ticket.netG : null})
    if (s.exception && !before.exception) push('review')
    before=s
  }
  return result
}

const ledgerLabels={
  opened:'Order created.', authorized:'Payment authorized.', canceled:'Authorization closed.',
  invalid:'Weight ticket rejected.', revised:'Invoice revised.', review:'Review required.'
}

export function project(state, history=[], events=[]) {
  const {order:o}=state
  const revision=state.trackerRevision ?? o.terms.revision
  const orderedG=integer(o.orderedG)
  const initialAmount=orderedG === null ? null : integer(orderedG*o.terms.rateCents/1000)
  let amountCents=integer(o.amountCents) ?? initialAmount ?? integer(o.invoice?.totalCents)
  let readyG=null, pickedG=0, deliveredG=0, finalG=null
  let authorizedCents=0, collectedCents=0, status=ledgerLabels.opened
  let decision=null, vendor=false, response=false
  const timeline=[], seen=new Set()
  const records=history.length ? history : [{at:state.updatedAt ?? o.createdAt,snapshot:state}]
  const changes=ledgerEvents(state,records)
  for (const event of events) {
    if (event.revision!==revision || !Object.hasOwn(outcomes,event.type) || !stamp(event.at)) continue
    changes.push(event)
  }
  changes.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
  for (const e of changes) {
    const at=stamp(e.at), type=e.type, g=integer(e.quantityG), cents=integer(e.amountCents)
    const key=e.id ?? JSON.stringify([type,at,g,cents])
    if (seen.has(key)) continue
    seen.add(key)
    const label=outcomes[type] ?? ledgerLabels[type]
    const details=[]
    switch (type) {
      case 'pending':
      case 'response':
        if (decision || vendor || collectedCents || response && type==='pending') continue
        if (type==='response') response=true
        break
      case 'partial':
      case 'final':
      case 'reweigh':
        if (decision || vendor || collectedCents) continue
        decision=type
        if (type==='reweigh') break
        if (type==='partial' && g) readyG=g
        if (type==='final') {
          finalG=g
          if (cents!==null) amountCents=cents
        }
        if (g) details.push(kg(g)+(type==='partial'?' ready now':''))
        if (type==='partial' && readyG && orderedG>readyG) details.push(kg(orderedG-readyG)+' due later')
        if (cents!==null) details.push(dollars(cents))
        break
      case 'ready':
        if (!g || readyG===g) continue
        readyG=g
        details.push(kg(g))
        break
      case 'invalid':
        readyG=null
        vendor=false
        break
      case 'authorized':
        if (!cents) continue
        authorizedCents=cents
        details.push(dollars(cents))
        break
      case 'canceled':
        authorizedCents=0
        vendor=false
        break
      case 'vendor':
        if (vendor || collectedCents) continue
        vendor=true
        if (cents!==null) amountCents=cents
        break
      case 'capture':
        if (!cents || collectedCents) continue
        collectedCents=cents
        details.push(dollars(cents))
        break
      case 'pickup':
      case 'delivery':
        if (!g) continue
        if (type==='pickup') pickedG+=g
        else deliveredG+=g
        details.push(kg(g))
        break
    }
    if (at) timeline.push({at,text:details.length ? label+' '+details.join(' · ') : label})
    if (!['revised','opened'].includes(type)) status=label
  }
  // Delivery and pickup can describe the same goods. A hold, payment or release
  // on its own must never turn into a shipped quantity.
  const shippedG=Math.max(pickedG,deliveredG)
  const target=finalG ?? orderedG
  const remainingG=target===null ? null : Math.max(0,target-Math.max(readyG ?? 0,shippedG))
  const short=remainingG>0 && readyG!==null
  const balanceLabel=short && decision==='partial' ? 'Due later' :
    short && decision!=='final' ? 'Awaiting a decision' : 'Remaining'
  if (state.exception) status=ledgerLabels.review
  return {
    id:o.id,kind:o.kind,number:o.number ?? o.po,
    counterparty:o.kind==='sales' ? o.buyer : o.exporter,
    orderedG,readyG,shippedG,remainingG,balanceLabel,amountCents,authorizedCents,collectedCents,
    currency:'usd',status,updatedAt:timeline.at(-1)?.at ?? null,history:timeline
  }
}
