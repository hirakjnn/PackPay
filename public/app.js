// PackPay operator desk. All changes reference the last reviewed server version.
const $ = selector => document.querySelector(selector)
const desk = $('#desk')
const compactScreen = matchMedia('(max-width: 680px)')
const nav = [...document.querySelectorAll('.tabs a')]
const tab = () => nav.find(a=>a.hash === location.hash)?.hash.slice(1) || 'buyer'
let state, busy = false, checkId = 0, dirty = false
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[c]))
const code = value => value ? '<code>'+escape(value)+'</code>' : '—'
const ref = value => compactScreen.matches && value?.length > 20
  ? `<details><summary>${code(value.slice(0,5)+'…'+value.slice(-7))}</summary>${code(value)}</details>` : code(value)
const fmt = (cents) => cents == null ? '—' : (cents / 100).toLocaleString('en-US', {
  style:'currency',currency:'USD',minimumFractionDigits:cents % 100 ? 2 : 0
})
const kg = g => Number.isFinite(g) ? (g/1000).toLocaleString('en-US') + ' kg' : '—'
const stamp = (iso, brief = false) => iso ? new Date(iso).toLocaleString('en-GB', {
  ...(!brief && {day:'numeric', month:'short',year:'numeric'}), hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Kolkata'
}) : '—'
const pairs = rows => `<dl class="pairs">${rows.map(([key,value])=>`<div><dt>${key}</dt><dd>${value}</dd></div>`).join('')}</dl>`
const metrics = rows => `<div class="metrics">${rows.map(([label,value])=>`<div><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>`
const notice = (type,title,detail='') => `<div role="status" class="notice ${type}"><strong>${title}</strong>${detail ? `<p>${detail}</p>` : ''}</div>`
const button = (action,label,style='primary') => `<button type="button" class="${style}" data-action="${action}">${label}</button>`
const next = (page,text) => `<a class="button primary" href="#${page}">${text} &nbsp;→</a>`
const demo = () => state.mode === 'rehearsal'
const held = () => state.payment.status === 'requires_capture' && !state.instruction && !state.exception
const paymentName = () => ({
  none:'Awaiting buyer', creating:'Opening Checkout', open:'Checkout open', requires_capture:'Authorized',
  pending:'Confirming', rechecking:'Rechecking', succeeded:'Captured', canceled:'Prior attempt closed', failed:'Failed'
})[state.payment.status] || 'Pending'
const dispatchName = () => state.pickedUpAt ? 'Picked up' : state.release && !state.exception ? 'Ready for pickup' : 'On hold'
const feeName = () => ({simulated:'Simulated',accepted:'Submitted',retry:'Retry pending',queued:'Queued'})[state.usage?.status] || 'Unbilled'
const clause = () => `<blockquote>“${escape(state.review.clause)}”<cite>${escape(state.order.po)} · Pricing terms, revision ${state.order.terms.revision}</cite></blockquote>`
const checkoutUrl = () => /^https:\/\/checkout\.stripe\.com\//.test(state.checkoutUrl) && !demo() && state.payment.status==='open' ? state.checkoutUrl : null

function ledger() {
  const {order:o,payment:p,release,decision,usage} = state
  const cap = o.terms.capCents
  const paid = p.status==='succeeded'
  const values = [
    ['Seller invoice '+escape(o.invoice.revision),fmt(o.invoice.totalCents)],
    ['Verified amount',fmt(decision.amountCents ?? release?.amountCents)]
  ]
  if (paid) values.push(['Authorization limit',fmt(cap)],['Unused authorization',fmt(cap - p.amountReceived)])
  else values.push(['Currently on hold',fmt(p.amountCapturable)],['Captured',fmt(p.amountReceived)])
  if (!demo() && Number.isSafeInteger(state.taxAtCheckoutCents))
    values.push(['Tax included in original hold',fmt(state.taxAtCheckoutCents)])
  return `<section class="ledger">
    <div class="row"><h3>Payment summary</h3><span class="status ${paid||held()?'ok':'warn'}">${paymentName()}</span></div>
    <div class="amount"><small>${paid?'Captured':'Authorization limit'}</small>${fmt(paid?p.amountReceived:cap)} <span>USD</span></div>
    ${pairs(values)}
    <div class="row warehouse"><small>Warehouse</small><strong class="${release&&!state.exception?'ok':'warn'}">${dispatchName()}</strong></div>
    <div class="row fee"><span>Usage fee · ${feeName()}</span><strong>${fmt(usage?.feeCents ?? 0)}</strong></div>
    <a class="ledger-link" href="#${tab()==='verification'?'audit':'verification'}">${tab()==='verification'?'View audit trail':'View payment records'}<span>→</span></a>
  </section>`
}

function reviewPanel() {
  const {review:r} = state
  const which = tab()==='buyer' ? 'contract' : ['forwarder','exporter'].includes(tab()) ? 'invoice':'payment'
  return `<section class="panel compact">
    <div class="row"><h3>${which==='payment'?'Payment review':'Document review'}</h3><span class="eyebrow">${which==='payment'?'Read only':'Advisory AI'}</span></div>
    <p>${escape(r[which])}</p>
    ${which==='payment' ? '' : `<details><summary>Evidence &amp; method</summary>
      <p>${escape(r.clause)} <small>${escape(state.order.po)} · Pricing terms</small></p>
      ${which==='invoice'?`<p>${escape(r.source)}</p>`:''}
      <p class="fine">${escape(r.model)} identifies the weight basis. The server checks amounts against signed evidence. Exporter approval is required.</p>
    </details>`}
  </section>`
}

function recent() {
  return `<section class="panel compact"><div class="row"><h3>Recent activity</h3><a href="#audit">View all →</a></div>
    <ul class="timeline">${state.audit.slice(-3).reverse().map(e=>`<li><time>${stamp(e.at,true)}</time><div><strong>${escape(e.action)}</strong> · ${escape(e.actor)}</div></li>`).join('')}</ul>
  </section>`
}

function cardEntry() {
  const card = '<svg width="24" height="20" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="1.5" y="2" width="21" height="16" rx="2"/><path d="M2 7h20M5 13h5"/></svg>'
  if (demo()) return `<div class="card-entry">
    <div class="row"><strong>${card} Card payment</strong><a href="http://localhost:4243/#buyer">Open Stripe sandbox ↗</a></div>
    <p class="fine">This rehearsal simulates the hold. For card entry, start <code>Sandbox.cmd</code> and open the Stripe sandbox. It keeps separate orders.</p>
  </div>`
  return `<div class="card-entry">
    <div class="row"><strong>${card} Pay by card</strong><span class="fine">Stripe Checkout</span></div>
    <p>Use Stripe’s secure page for your test card number, expiry, CVC and US addresses.</p>
    <details><summary>Test card details</summary>
      <p>Use <code>4242 4242 4242 4242</code>, a future expiry, any three-digit CVC and fictional contact details. Never enter a real card.</p>
    </details>
  </div>`
}

function buyer() {
  const {order:o,payment:p,consentAt,instruction,release,exception} = state
  const cap = fmt(o.terms.capCents)
  let heading = 'Review purchase terms', action = ''
  if (!exception && !instruction && ['none','canceled','creating'].includes(p.status)) {
    const retry = p.status === 'creating'
    action = `${p.status==='canceled'?'<p class="fine">The last checkout closed without payment. Accept the terms below to start a new one.</p>':''}${cardEntry()}<form id="consent">
      ${retry ? notice('warn','Checkout is incomplete','Resume the same attempt to avoid a second authorization.') :
        `<label class="check"><input type="checkbox" required name="agree">I accept these terms and authorize a temporary hold of up to ${cap}.</label>`}
      <div class="actions"><button class="primary">${retry?'Resume Checkout':demo()?'Simulate '+cap+' hold':'Pay by card via Stripe Checkout ↗'}</button>
        <small>${demo()?'Local only':'Temporary hold up to '+cap}</small></div>
      </form>`
  } else if (p.status==='open' && !exception) {
    heading = 'Complete your authorization'
    action = `${cardEntry()}<div class="actions">
      ${checkoutUrl()?`<a class="button primary" href="${escape(checkoutUrl())}">Add card details on Stripe ↗</a>`:''}
      ${button('refresh','Check payment','')}${button('cancel','Close Checkout','link danger')}</div>`
  } else if (held()) {
    const safe = p.captureBefore > Date.now()/1000+900
    heading = safe ? 'Card authorization in place' : 'A fresh card hold is required'
    action = safe ? `${notice('ok',fmt(p.amountCapturable)+' on hold','No money collected. The card hold expires '+stamp(p.captureBefore*1000)+' IST.')}
      <div class="actions">${next(o.ticket?.code==='VERIFIED'?'exporter':'forwarder',o.ticket?.code==='VERIFIED'?'Review invoice':'Record warehouse weight')}
      ${button('cancel','Cancel hold','link danger')}</div>` :
      notice('warn','The current hold is too close to expiry.','Recheck payment and cancel the remaining authorization before placing a fresh hold.')+
      `<div class="actions">${button('refresh','Recheck payment')}${button('cancel','Cancel hold','link danger')}</div>`
  } else {
    heading = release?'Payment confirmed':'Payment under review'
    action = `<div class="actions">${next('dispatch','Check pickup status')}${button('refresh','Recheck payment','link')}</div>`
  }
  return `<section class="panel buyer-panel">
    <div class="eyebrow">Buyer &nbsp; / &nbsp; ${escape(o.buyer || 'New York Apparel')}</div>
    <h2>${heading}</h2>
    ${clause()}
    ${action}
    ${metrics([['Minimum net',kg(o.terms.minG)],['Maximum net',kg(o.terms.maxG)],['Unit rate',fmt(o.terms.rateCents)+' / kg']])}
    <p class="fine">Seller &nbsp;<strong>${escape(o.exporter || 'Tiruppur Mills')}</strong> &nbsp; · &nbsp; Warehouse 04, Tiruppur</p>
    <p class="fine">Pay only for verified fabric. Any unused hold is released after capture. ${demo()?'Tax is not calculated in rehearsal.':'Tax depends on the merchant’s registrations.'}</p>
    ${consentAt?`<details><summary>${p.status==='canceled'?'Previous attempt · Terms':'Terms'} accepted ${stamp(consentAt)}</summary><p>Revision ${o.terms.revision} · ${code(o.terms.hash)}</p></details>`:''}
  </section>${recent()}`
}

function ticketProof(t) {
  return `<details><summary>${escape(t.ticket)} · ${kg(t.netG)} · ${t.verified?'Signature verified':'Rejected'} · ${stamp(t.observedAt,true)}</summary>
    ${pairs([['Measured',stamp(t.observedAt)],['Gross / packaging',kg(t.grossG)+' / '+kg(t.tareG)],['Seal',code(t.seal)],['Scale',code(t.scaleId)],['Outcome',code(t.code)],['Evidence hash',code(t.hash)],['Ed25519 signature',code(t.signature)]])}
    <pre>${escape(t.payload)}</pre></details>`
}

function ticketFinding() {
  const t = state.order.ticket
  if (!t) return ''
  if (state.decision.code==='INVALID_EVIDENCE' || !t.verified)
    return notice('bad','Ticket rejected', t.seal!==state.order.seal?'The seal differs from '+escape(state.order.seal)+'. Inspect the load again.':'Signature, timestamp or ticket details failed verification. Submit a fresh reading.')
  if (t.code==='OUTSIDE_TERMS')
    return notice('warn',kg(t.netG)+' falls outside the approved range','The signature is valid. Reweigh the shipment or request new buyer terms.')
  return notice('ok',escape(t.ticket)+' verified · '+kg(t.netG)+' net',escape(state.review.invoice))
}

function forwarder() {
  const o=state.order, t=o.ticket
  const unused = id => !o.tickets.some(item=>item.verified && item.ticket===id)
  const valid=t?.code==='VERIFIED' && state.decision.code!=='INVALID_EVIDENCE'
  const custom=o.standard===false
  let n=902
  while(!unused('WH-'+n)) n++
  const editor = `<form id="weigh">
    <fieldset><legend>Scale simulator</legend>
      ${custom ? `<p class="fine">Enter measured weights for ${escape(o.po)}. The approved net range is ${kg(o.terms.minG)} to ${kg(o.terms.maxG)}.</p>` : `<div class="choices">
        <button type="button" data-preset="short" aria-pressed="false" ${unused('WH-901')?'':'disabled'}><strong>940 kg</strong><small>Short shipment</small></button>
        <button type="button" data-preset="tamper" aria-pressed="false"><strong>Edited ticket</strong><small>Signature test</small></button>
        <button type="button" data-preset="normal" aria-pressed="true"><strong>970 kg</strong><small>Standard load</small></button>
      </div>`}
      <div class="fields">
        <label>Ticket ID<input name="ticket" required pattern="WH-[0-9]+" maxlength="40" value="WH-${n}"></label>
        <label>Seal<input name="seal" required maxlength="40" value="${escape(o.seal)}"></label>
        <label>Gross (kg)<input name="gross" required type="number" min="0.001" max="10000" step="0.001" value="${custom?'':1040}"></label>
        <label>Packaging (kg)<input name="tare" required type="number" min="0" max="10000" step="0.001" value="${custom?'':70}"></label>
      </div>
      ${t?`<label>Reason for new reading<input name="reason" required maxlength="200" value="Fresh scale reading after inspection"></label>`:''}
      <div class="row"><span>Net weight &nbsp; <strong><output id="net">${custom?'—':'970 kg'}</output></strong></span><small>Scale bay_04_a · <time id="observed">${stamp(Date.now(),true)}</time> IST</small></div>
      <div class="actions"><button class="primary" id="submit-ticket">Sign &amp; submit ticket</button></div>
    </fieldset>
  </form>`
  return `<section class="panel">
    <div class="eyebrow">Forwarder &nbsp; / &nbsp; Warehouse 04</div><h2>Record the weight</h2>
    <p class="lead">Match the seal and enter the two scale readings separately. The local simulator signs each record at submission.</p>
    ${ticketFinding()}
    ${valid?`<div class="actions">${next('exporter','Review invoice')}</div>`:''}
    ${held() ? valid ? `<details><summary>Record a reweigh</summary><p>Changing the weight voids exporter approval.</p>${editor}</details>` : editor :
       !state.instruction?`<p><a href="#buyer">Authorize the order</a> before submitting a ticket.</p>`:'<p>Weighing is closed for this order.</p>'}
  </section>
  ${t?`<section class="panel compact"><h3>Scale records</h3>${o.tickets.slice().reverse().map(ticketProof).join('')}</section>`:recent()}`
}

function exporter() {
  const {order:o, decision:d, instruction, release} = state
  const t=o.ticket, draft=o.invoices[0], i=o.invoice
  const amount = instruction?.amountCents ?? d.amountCents
  const delta = amount==null ? null : draft.totalCents - amount
  let action='', heading='Check the invoice'
  if (instruction) {
    heading = release?'Invoice collected':'Capture requested'
    action = next('dispatch','Check dispatch')
  } else if (!held()) action = next('buyer','Review authorization')
  else if (d.code==='CORRECT_INVOICE') {
    heading='Correct the invoice by '+fmt(Math.abs(d.correctionCents))
    const revision = o.invoices.length < 26 ? String.fromCharCode(65+o.invoices.length) : o.invoices.length+1
    action=button('revise','Save invoice '+revision+' for '+fmt(amount))
  } else if (d.code==='AWAITING_APPROVAL') {
    heading = 'Review invoice '+escape(i.revision)
    action = button('approve','Approve '+fmt(amount)+' as exporter')
  } else if (d.code==='READY_TO_CAPTURE') {
    heading = 'Invoice '+escape(i.revision)+' approved'
    action = button('capture','Capture '+fmt(amount)) + '<small>One final charge</small>'
  } else if (d.code==='REAUTHORIZE') action=next('buyer','Request a fresh hold')
  else action=next('forwarder','Check warehouse ticket')
  return `<section class="panel">
    <div class="eyebrow">Exporter &nbsp; / &nbsp; ${escape(o.exporter || 'Tiruppur Mills')}</div><h2>${heading}</h2>
    ${clause()}
    ${t?.verified?metrics([['Gross',kg(t.grossG)],['Packaging',kg(t.tareG)],['Net weight',kg(t.netG)]]):''}
    <div class="table-wrap"><table aria-label="Invoice comparison">
      <thead><tr><th>Record</th><th class="num">Fabric</th><th class="num">Total</th></tr></thead>
      <tbody>
        ${o.invoices.map(row=>`<tr><th scope="row">Invoice ${escape(row.revision)}</th><td class="num">${kg(row.grams)}</td><td class="num">${fmt(row.totalCents)}</td></tr>`).join('')}
        <tr class="total"><th scope="row">Verified amount</th><td class="num">${amount!=null?kg(t.netG):'—'}</td><td class="num">${fmt(amount)}</td></tr>
      </tbody>
    </table></div>
    ${amount==null?ticketFinding() || '<p>The warehouse must submit a signed weight ticket first.</p>':
       d.code==='CORRECT_INVOICE'?notice('warn','Invoice '+escape(i.revision)+' needs correction',
       i.grams===t.grossG?'The draft includes '+kg(t.tareG)+' of packaging. Only net fabric is billable.':'The draft must match the verified net weight and agreed rate.'):
       delta?notice('ok',fmt(Math.abs(delta))+' '+(delta>0?'removed from':'added to')+' invoice A',
       (draft.grams===t.grossG?'Packaging is excluded. ':'')+fmt(o.terms.capCents-amount)+' of the card hold '+(release?'was':'will be')+' left unused.'):
       notice('ok','The invoice agrees with the verified weight.')}
    ${d.code==='REAUTHORIZE'&&!instruction?notice('warn','Cancel the old hold and authorize again before capture.') : ''}
    <div class="actions">${action}</div>
    <details><summary>Source records &amp; approval</summary>
      <p>${escape(state.review.source)}</p>
      ${t?ticketProof(t):''}
      ${pairs([['Invoice hash',code(i.hash)],['Approved',stamp(o.approval?.approvedAt)],['Decision hash',code(o.approval?.decisionHash)]])}
    </details>
  </section>${recent()}`
}

function billing() {
  const u = state.usage
  return `<section class="panel compact">
    <div class="row"><h3>Shipment checks</h3><span class="status ${u?.status==='retry'?'warn':''}">${feeName()}</span></div>
    <p>The software fee is separate from the fabric payment. Each clearance counts once at $2 per shipment.</p>
    ${u?pairs([['Billable checks','1 × '+fmt(u.feeCents)],['Usage ID',ref(u.transactionId)],['Recorded',stamp(u.timestamp)],['Delivery attempts',u.attempts],['Receipt',ref(u.receipt)]]) : ''}
    <p class="fine">${!state.metronomeConfigured || u?.status==='simulated'?'Local usage only. No event sent to Metronome.':
      'Metronome sandbox · Event submission does not confirm an invoice or fee payment.'}</p>
    ${u?.status==='retry'?button('retryUsage','Retry usage delivery',''):''}
  </section>`
}

function dispatch() {
  const {release:r,order:o,pickedUpAt,instruction,exception} = state
  const waiting = instruction && !r && !exception
  const uncertain = waiting && state.payment.status==='rechecking'
  const retry = uncertain && state.audit.at(-1)?.action==='Payment checked'
  const status = exception ? 'A finance review is required before further action.' :
      pickedUpAt?'The warehouse recorded physical handover.':r?'The payment matches the approved invoice. Check the seal before handing over the load.':
      uncertain?retry?'The hold is still available. Retry only the original approved request with the same reference.':'The capture result is uncertain. Recheck the original payment before retrying.':
      waiting?'Awaiting the matching signed payment success event. Leave the shipment in the warehouse.':
      !held()?'The buyer must first authorize the order.':
      o.ticket?.code!=='VERIFIED'?'A verified, in-range weight ticket is required.':'The exporter must approve the exact revision and request capture.'
  return `<section class="panel">
    <div class="eyebrow">Dispatch desk &nbsp; / &nbsp; Warehouse 04</div>
    <h2 class="${r&&!exception?'ok':'warn'}" role="status">${dispatchName()}</h2>
    <p class="lead">${status}</p>
    ${metrics([['Seal',escape(o.seal)],['Verified net',o.ticket?.verified?kg(o.ticket.netG):'—'],['Captured',fmt(state.payment.amountReceived)]])}
    ${pairs([['Approved invoice',o.approval ? escape(o.approval.revision)+' · '+fmt(o.approval.amountCents):'—'],
       ['Release ID',code(r?.id)],['Cleared at',stamp(r?.at)],[demo()?'Simulated event':'Stripe event',ref(r?.eventId)],['Physical pickup',stamp(pickedUpAt)]])}
    <div class="actions">
      ${exception||pickedUpAt ? next('verification','Verify payment') :
        r?button('pickup','Record handover')+'<a href="#verification">Verify payment →</a>':
        retry?button('capture','Retry capture of '+fmt(instruction.amountCents))+'<a href="#verification">View records →</a>':
        waiting?button('refresh','Recheck payment','')+'<a href="#verification">View records →</a>':
        !held()?next('buyer','Review authorization'):
        o.ticket?.code!=='VERIFIED'?next('forwarder','View weights'):next('exporter','View invoice')}
    </div>
  </section>${billing()}`
}

function verification() {
  const {payment:p,order:o,sessionId,release} = state
  const dashboard = !demo() && /^pi_[a-zA-Z0-9_-]+$/.test(p.id || '')
  return `<section class="panel">
    <div class="eyebrow">${demo()?'Simulated records':'Stripe sandbox'} &nbsp; / &nbsp; Read only</div>
    <h2>Independent payment check</h2>
    <p class="lead">Compare the Checkout Session, payment and card charge with the approved amount and warehouse release.</p>
    <div id="checks" role="status"></div>
    <div class="actions">${button('verify','Run check again')}
      ${dashboard?`<a href="https://dashboard.stripe.com/test/payments/${p.id}" target="_blank" rel="noreferrer">Open Stripe record ↗</a>`:''}
    </div>
  </section>
  <section class="panel compact"><h3>Order records</h3>
    ${pairs([['Shipment',ref(o.id)],['Checkout Session',ref(sessionId)],['PaymentIntent',ref(p.id)],['Hold deadline',stamp(p.captureBefore*1000)],['Approved',fmt(o.approval?.amountCents)],['Captured',fmt(p.amountReceived)],['Success event',ref(release?.eventId)]])}
    <p><a href="#operations">View database and event records →</a></p>
  </section>${billing()}`
}

async function runVerification() {
  const target = $('#checks'), id = ++checkId, version=state.version
  if (!target) return
  target.textContent='Checking payment records…'
  try {
    const result = await request('/api/verify')
    if (id!==checkId || version!==state.version) return
    const [tone,label] = ({verified:['ok','Verified'],pending:['warn','Pending'],stop:['bad','Stop for review']})[result.status]
    target.innerHTML=notice(tone,(demo()?'Rehearsal · ':'')+label,escape(result.message))+
      `<ul class="timeline">${result.checks.map(check=>`<li><span class="status ${check.ok?'ok':'bad'}">${check.ok?'Pass':'Stop'}</span>
        <div><strong>${escape(check.name)}</strong><p>${escape(check.detail)}</p></div></li>`).join('')}</ul>`
  } catch (err) {
    if (id===checkId) target.innerHTML=notice('bad','Verification unavailable',escape(err.message))
  }
}

function audit() {
  const rows = state.audit.slice().reverse()
  return `<section class="panel">
    <div class="row"><h2>Transaction audit trail</h2><a class="button" href="/api/audit" download>Download JSON</a></div>
    <p>${state.audit.length} entries · Newest first · Shipment ${code(state.order.id)}</p>
    ${demo()&&state.release?`<div class="row">${button('replay','Replay simulated event','')}<small>One clearance · One usage record</small></div>`:''}
    ${compactScreen.matches ? `<ul class="timeline">${rows.map(e=>`<li><div>
      <small>#${e.seq} · ${stamp(e.at)} · ${escape(e.actor)}</small>
      <h4>${escape(e.action)}</h4><p>${escape(e.detail)}</p>
      <details><summary>Record hash</summary>${code(e.hash)}</details></div></li>`).join('')}</ul>` :
    `<div class="table-wrap" tabindex="0" role="region" aria-label="Audit entries">
      <table><thead><tr><th>No.</th><th>Time (IST)</th><th>Actor</th><th>Action &amp; evidence</th></tr></thead>
      <tbody>${rows.map(e=>`<tr><td>${e.seq}</td><td>${stamp(e.at)}</td><td>${escape(e.actor)}</td>
        <td><strong>${escape(e.action)}</strong><p>${escape(e.detail)}</p><details><summary>Record hash</summary>${code(e.hash)}</details></td></tr>`).join('')}</tbody></table>
    </div>`}
  </section>`
}

const pages={buyer, forwarder, exporter, dispatch, verification, audit}
function newOrderBlock() {
  if (state.exception) return 'Resolve the current payment exception first.'
  if (['retry','queued'].includes(state.usage?.status)) return 'Finish the current usage delivery before opening another order.'
  if (!state.release && (state.instruction || !['none','canceled'].includes(state.payment.status)))
    return 'Complete this order or close the outstanding authorization before opening another order.'
  return ''
}

async function operations(target) {
  try {
    const {renderOperations}=await import('./operations.js')
    if (target.isConnected) await renderOperations(target)
  } catch {
    target.innerHTML=notice('warn','Operations unavailable','Check the local server and refresh to reconnect.')
  }
}

function render(focus=false) {
  if (!state) return
  const view = tab()
  $('#order-kind').textContent=state.order.kind==='sales'?'Sales order':'Purchase order'
  const o=state.order
  for(const key of ['po','sku','lot','seal']) $('#'+key).textContent=o[key]
  $('#product').textContent=o.product || 'Cotton jersey'
  $('#foot-po').textContent=o.po
  const connected=!demo() && state.stripeConfigured
  const env = demo()?'Rehearsal · Stripe offline': connected?'Stripe sandbox · Connected'+(state.merchant?' · …'+state.merchant.slice(-4):''):'Stripe disconnected'
  $('#environment').textContent = env
  $('#environment').classList.toggle('sandbox',connected)
  $('#environment').title='View the order database and payment events'
  const newButton=$('[data-action="new"]')
  const reason=newOrderBlock()
  newButton.disabled=!!reason
  newButton.title=reason || 'Create a new purchase order'
  $('[data-action="reset"]').hidden = !demo()
  $('#footnote').textContent = env+' · No real funds moved'
  nav.forEach(a=>{
    if(a.hash==='#'+view) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  })
  document.title = $('nav [aria-current]').lastChild.textContent+' · '+o.po+' · PackPay'
  const warning = state.exception ? notice('bad','Finance review required',escape(state.exception)) : ''
  desk.className = ['audit','operations'].includes(view)?'stack':'layout'
  desk.innerHTML = view==='operations'?warning+'<div id="ops" tabindex="-1"><p role="status">Reading the order database…</p></div>':
    view==='audit'?warning + audit():
    `<div class="stack">${warning}${pages[view]()}</div><aside class="stack">${ledger()}${reviewPanel()}</aside>`
  if (view==='verification') runVerification()
  if (view==='operations') operations($('#ops'))
  if (focus) {
    const h=desk.querySelector('h2') || $('#ops')
    h.tabIndex = -1
    h.focus({preventScroll:true})
    if ($('nav').getBoundingClientRect().top<0) $('nav').scrollIntoView()
  }
}

function problem(message='') {
  const p=$('#new-order').open ? $('#form-error') : $('#problem')
  p.hidden = !message
  p.textContent=message
  if (message) p.scrollIntoView({block:'nearest'})
}

// A late event for this payment may update the ledger while the scale
// operator types. Keep edits only when the underlying evidence is unchanged.
function applySync(data) {
  const f=$('#weigh')
  const same=f && state?.order.id===data.order.id && state.payment.id===data.payment.id &&
    state.order.ticket?.hash===data.order.ticket?.hash
  const draft = same ? new FormData(f) : null
  state = data
  render()
  const fresh=$('#weigh')
  if (draft && fresh) {
    for (const [name,value] of draft) fresh.elements[name].value=value
    if (fresh.closest('details')) fresh.closest('details').open=f.closest('details').open
    fresh.dataset.choice=f.dataset.choice ?? 'normal'
    preview(fresh)
  }
}

async function request(url,init={}) {
  const res = await fetch(url,{cache:'no-store', ...init})
  const data=await res.json()
  if (!res.ok) throw Error(data.error || 'The order could not be updated. Review the latest records.')
  return data
}

async function sync() {
  if (busy) { dirty = true; return }
  try {
    const data = await request('/api/state')
    if (busy) {dirty=true;return}
    $('#network').hidden = true
    if (!state || data.version > state.version || data.mode!==state.mode) applySync(data)
  } catch {
    $('#network').hidden = false
    $('#network').textContent='The order desk is offline. Check the local server. Reconnecting…'
  }
}

async function act(action,fields={},version=state.version) {
  if (busy) return
  if (version !== state.version) return problem('The order changed. Review it before trying again.')
  busy = true
  problem()
  desk.setAttribute('aria-busy','true')
  document.querySelectorAll('button:enabled').forEach(b=>{b.disabled=true;b.dataset.busy='true'})
  try {
    const data=await request('/api/action',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,version,...fields})
    })
    state = data
    if (action==='accept' && checkoutUrl()) return location.assign(checkoutUrl())
    if (action==='create') $('#new-order').close()
    if (action==='reset'||action==='create') location.hash='buyer'
    if (action==='capture') location.hash='dispatch'
    render(true)
  } catch(err) {
    dirty=true
    problem(err.message)
  } finally {
    busy=false
    desk.removeAttribute('aria-busy')
    document.querySelectorAll('[data-busy]').forEach(b=>{b.disabled=false;delete b.dataset.busy})
    $('[data-action="new"]').disabled=!!newOrderBlock()
    if (dirty) {dirty=false;sync()}
  }
}

const confirmations = {
  reset:['Start a new rehearsal?','The current run will be archived. Download the audit first if you need a copy.','Start again'],
  cancel:['Cancel authorization?','This closes the open Checkout or cancels the uncaptured hold. The buyer must authorize again.','Cancel authorization'],
  pickup:['Record physical pickup?','Confirm that the seal matched the shipment and the goods have been handed over.','Confirm handover']
}

function confirmAction(action) {
  const dialog = $('#confirmation'), version=state.version
  const [heading,detail,label]=confirmations[action]
  $('#dialog-title').textContent=heading
  $('#dialog-text').textContent=action==='pickup'?'Seal '+state.order.seal+'. '+detail:detail
  $('button[value="confirm"]').textContent=label
  $('button[value="confirm"]').className=action==='pickup'?'primary':'danger'
  dialog.returnValue=''
  dialog.onclose = () => {
    if (dialog.returnValue==='confirm') act(action,{},version)
  }
  dialog.showModal()
}

function readings(form) {
  const {gross,tare,ticket,seal,reason}=form.elements
  return {grossG:Math.round(gross.valueAsNumber*1000),tareG:Math.round(tare.valueAsNumber*1000),
    ticket:ticket.value.trim(),seal:seal.value.trim(),tamper:form.dataset.choice==='tamper',
    reason:reason?.value.trim() || 'Initial weighing'}
}
function preview(form) {
  const {grossG,tareG,tamper}=readings(form)
  const valid = grossG > tareG && tareG>=0
  $('#net').textContent=valid?kg(grossG-tareG):'Check readings'
  form.elements.tare.setCustomValidity(valid?'':'Packaging must weigh less than the gross load.')
  $('#submit-ticket').textContent=tamper?'Submit edited ticket':'Sign & submit ticket'
  for (const b of form.querySelectorAll('[data-preset]'))
    b.setAttribute('aria-pressed',String(b.dataset.preset===form.dataset.choice))
}

const orderForm=$('#order-form')
function orderInput() {
  const f=orderForm.elements
  const read=(name,scale)=>Math.round(f[name].valueAsNumber*scale)
  const fields={
    minG:read('minKg',1000), maxG:read('maxKg',1000), invoiceG:read('invoiceKg',1000), rateCents:read('rate',100)
  }
  for (const name of ['po','sku','lot','seal']) {
    const value=f[name].value.trim()
    fields[name]=value.toUpperCase()
    f[name].setCustomValidity(/^[a-z0-9_-]+$/i.test(value)?'':'Use letters, numbers, hyphens or underscores.')
  }
  for(const name of ['buyer','exporter','product']) {
    fields[name]=f[name].value.trim()
    f[name].setCustomValidity(!fields[name] || /[<>]/.test(fields[name])?'Enter a name without angle brackets.':'')
  }
  const {minG,maxG,rateCents,invoiceG}=fields
  for(const [name,g] of [['minKg',minG],['maxKg',maxG],['invoiceKg',invoiceG]]) {
    const cents=g*rateCents/1000
    const calculated=Number.isFinite(cents)
    const issue=name==='maxKg'&&minG>maxG?'The maximum must be at least the minimum.':
      !calculated?'':!Number.isSafeInteger(cents)?'Choose a weight and rate that produce whole cents.':
      cents<50 || cents>99999999?'The amount must be between $0.50 and $999,999.99.':''
    f[name].setCustomValidity(issue)
    const target=name==='maxKg'?$('#ceiling'):name==='invoiceKg'?$('#draft-total'):null
    if (target) target.textContent=calculated&&!issue?fmt(cents):'—'
  }
  return fields
}
function startOrder() {
  const reason=newOrderBlock()
  if (reason) return problem(reason)
  orderForm.reset()
  orderForm.dataset.version=state.version
  $('#form-error').hidden=true
  orderInput()
  $('#new-order').showModal()
}
orderForm.addEventListener('input',orderInput)
orderForm.addEventListener('submit',e=>{
  e.preventDefault()
  const fields=orderInput()
  const orderedG=Math.round(orderForm.elements.ordered.valueAsNumber*1000)
  if (orderForm.reportValidity()) act('create',{fields,orderedG,kind:orderForm.elements.kind.value},Number(orderForm.dataset.version))
})

document.addEventListener('click',event=>{
  const target=event.target.closest('button')
  if (!target || !state || busy) return
  const {action,preset}=target.dataset
  if (preset) {
    const f = target.form
    f.dataset.choice=preset
    f.elements.ticket.value=preset==='short'?'WH-901':f.elements.ticket.defaultValue
    f.elements.seal.value=state.order.seal
    f.elements.gross.value=preset==='short'?'1010':'1040'
    f.elements.tare.value='70'
    preview(f)
  } else if (action==='new') startOrder()
  else if (action==='dismiss') $('#new-order').close()
  else if (action==='verify') runVerification()
  else if (Object.hasOwn(confirmations,action)) confirmAction(action)
  else if (action) act(action)
})

desk.addEventListener('input',e=>{
  const form=e.target.form
  if (form?.id==='weigh' && e.target.name!=='reason') {
    form.dataset.choice=''
    preview(form)
  }
})
desk.addEventListener('submit',e=>{
  e.preventDefault()
  if (e.target.id==='weigh') act('ticket',readings(e.target))
  if (e.target.id==='consent') act('accept')
})

window.addEventListener('hashchange',()=>{problem();render(true)})
compactScreen.addEventListener('change',()=>{if(['audit','verification','dispatch'].includes(tab())) render()})
window.addEventListener('pageshow',e=>{if(e.persisted) sync()})
setInterval(()=>{const clock=$('#observed');if(clock) clock.textContent=stamp(Date.now(),true)},1000)
const events=new EventSource('/api/events')
function leaveDesk(){
  events.close()
  document.body.replaceChildren()
  location.replace('/login')
}
events.addEventListener('desk-update',()=>window.dispatchEvent(new Event('desk-update')))
events.onmessage=e=>{if(e.data==='signed-out') return leaveDesk(); if(!state || Number(e.data)!==state.version) sync()}
new BroadcastChannel('packpay-account').onmessage=leaveDesk
events.onopen=()=>sync()
events.onerror=()=>{
  $('#network').hidden=false
  $('#network').textContent='Reconnecting to the order desk…'
}
setInterval(()=>{if (events.readyState!==1 || !state || !$('#network').hidden) sync()},4000)
await sync()
if (state && demo() && new URLSearchParams(location.search).has('return')) {
  problem('This desk is in rehearsal mode. A Stripe return cannot update a simulated payment. Verify the original Checkout in its sandbox.')
}
if (state && !demo() && state.sessionId && state.payment.status==='open' &&
    new URLSearchParams(location.search).get('return')==='success') await act('refresh')
if (location.search) history.replaceState(null,'',location.pathname+location.hash)
