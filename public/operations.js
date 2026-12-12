// Read-only projection. Changing the selection never changes the order in the
// trade desk. Keep an archived selection open across server-sent updates.
let selected=null
let request=0
const esc=value=>String(value??'—').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const money=n=>n==null?'—':(n/100).toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:n%100?2:0})
const format=new Intl.DateTimeFormat('en-GB',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Kolkata'})
const time=at=>at?`<time datetime="${esc(at)}">${format.format(new Date(at))}</time>`:'—'
const code=value=>value?`<code>${esc(value)}</code>`:'—'
const pairs=rows=>`<dl class="pairs">${rows.map(([title,value])=>`<div><dt>${title}</dt><dd>${value}</dd></div>`).join('')}</dl>`
const paymentLabels={none:'Awaiting buyer',creating:'Creating Checkout',open:'Checkout open',requires_capture:'Authorized',pending:'Confirming payment',rechecking:'Rechecking payment',succeeded:'Captured',canceled:'Canceled',failed:'Failed'}
const status=r=>r.review?'Review required':r.pickup?'Picked up':r.release?'Cleared':paymentLabels[r.paymentStatus]||'Pending'

function summary(d){
  const c=d.counts
  return `<section class="panel ops-summary">
    <div class="row"><div>
      <div class="eyebrow">${d.mode==='sandbox'?'Stripe sandbox':'Local rehearsal · Simulated payments'} &nbsp; / &nbsp; Read only</div>
      <h2>Operations</h2>
    </div>
    <div class="ops-actions">
      <span class="status ${d.intact?'ok':'bad'}">${d.intact?'Audit chain intact':'Audit chain failed'}</span>
      <button type="button" data-ops-refresh>Refresh records</button>
    </div></div>
    <div class="ops-counts">${[['Shipments',c.runs],['Audit entries',c.history],['Capture requests',c.commands],['Events received',c.events],['Clearances',c.releases],['Usage records',c.usage]].map(([title,n])=>
      `<div><small>${title}</small><strong>${n}</strong></div>`).join('')}</div>
    <div class="row fine">
      <span>SQLite ${esc(d.sqlite)} · ${esc(d.journal.toUpperCase())} · Ledger version ${c.version??0}</span>
      <span role="status">All shipments · Read ${time(d.at)} IST</span>
    </div>
    ${!d.intact?'<p class="notice bad">The saved history failed its integrity check. Keep pickup on hold and request a review.</p>':''}
    ${c.pending?`<p class="notice warn">${c.pending} pending in the event inbox.</p>`:''}
  </section>`
}

function activity(r){
  return `<section class="panel compact">
    <div class="row"><h3>Saved changes</h3><small>Newest first · ${r.activity.length} of ${r.total}</small></div>
    <p class="fine">Each entry records a committed database change. Open an entry for its hash.</p>
    <div class="ops-list" tabindex="0" role="region" aria-label="Database changes">
    ${r.activity.map(entry=>`<details>
      <summary><span class="mono">#${entry.seq}</span> ${esc(entry.action)}
        <small>${esc(entry.actor)} · ${time(entry.at)}</small>
      </summary>
      ${code(entry.hash)}
    </details>`).join('')}
    </div>
  </section>`
}

function records(r){
  const {command:c,release:l,usage:u}=r
  return `<section class="panel compact">
    <h3>Payment records</h3>
    ${pairs([['Payment status',esc(paymentLabels[r.paymentStatus])],['Current hold',money(r.held)],['Received',money(r.collected)],
      ['Checkout attempts',r.attempt],['Session',code(r.sessionId)],['PaymentIntent',code(r.paymentId)]])}
    <div class="ops-block">
      <h4>Capture request</h4>
      ${c?`${pairs([['Requested',time(c.at)],['Approved amount',money(c.amount)]])}
        <details><summary>Approval hash</summary>${code(c.decision)}</details>`:'<p class="fine">No capture request saved.</p>'}
    </div>
    <div class="ops-block">
      <h4>Warehouse clearance</h4>
      ${l?pairs([['Release',code(l.id)],['Cleared',time(l.at)],['Amount',money(l.amount)],['Event',code(l.eventId)],['Handover',r.pickup?time(r.pickup):'Pending']]):'<p class="fine">No release recorded. Pickup is on hold.</p>'}
    </div>
    <div class="ops-block">
      <h4>Usage billing</h4>
      ${u?pairs([['Recorded',time(u.at)],['Usage ID',code(u.id)],['Check fee',money(u.fee)],['Ingest attempts',u.attempts],['Delivery',esc(({simulated:'Simulated locally',retry:'Retry pending',queued:'Queued',accepted:'Accepted by Metronome'})[u.status])]]):'<p class="fine">A clearance creates one usage record.</p>'}
    </div>
  </section>`
}

function inbox(r,mode){
  const simulated=mode==='rehearsal'
  return `<section class="panel compact">
    <div class="row"><h3>${simulated?'Simulated event inbox':'Stripe webhook inbox'}</h3><small>${r.events.length} received for this shipment</small></div>
    <p class="fine">${simulated?'The rehearsal uses a local event generator.':'These events passed signature verification before storage.'} Duplicate deliveries share the same event ID.</p>
    ${r.events.length?`<div class="ops-inbox">
      ${r.events.map(e=>`<div>
        <span>${time(e.at)}</span>
        <div><strong>${esc(e.type)}</strong>${code(e.id)}</div>
        <span>${e.amount===null?'':money(e.amount)}</span>
        <span class="status ${e.processed?'ok':'warn'}">${e.processed?'Processed':'Queued'}</span>
      </div>`).join('')}
    </div>`:'<p class="ops-empty">No events received for this shipment yet.</p>'}
  </section>`
}

function show(target,data){
  const active=data.runs[0]
  const r=data.runs.find(row=>row.id===selected) || active
  target.innerHTML=`<div class="stack ops">
    ${summary(data)}
    ${data.hasCaptureCheck?`<section class="panel compact">
      <div class="row"><h3>Stripe sandbox capture test</h3><button type="button" data-check-stripe>Check directly with Stripe</button></div>
      <p class="fine">A separate test Visa payment checks partial capture. It does not authorize or release any shipment.</p>
      <div role="status" data-check-result></div>
    </section>`:''}
    ${r?`<section class="panel compact">
      <div class="row">
        <div><h3>Shipment history</h3>
          <p class="fine">${r===active?'Current shipment':'Archived shipment'} · Opened ${time(r.opened)} IST</p>
        </div>
        <label class="ops-select">Inspect shipment
          <select data-ops-run>${data.runs.map((run,i)=>`<option value="${i}" ${r===run?'selected':''}>${!i?'Current · ':''}${esc(run.po)} · ${esc(run.id?.slice(-8))} · ${esc(status(run))}</option>`).join('')}</select>
        </label>
      </div>
      <p>${code(r.id)} · Invoice ${esc(r.invoice)}${r.ticket?' · '+esc(r.ticket):''}</p>
      ${data.counts.runs>data.runs.length?`<p class="fine">Showing the latest ${data.runs.length} shipments.</p>`:''}
    </section>
    ${inbox(r,data.mode)}
    <div class="ops-grid">${records(r)}${activity(r)}</div>`:'<p class="panel">The database contains no shipments.</p>'}
  </div>`
  const check=target.querySelector('[data-check-stripe]')
  if(check) check.onclick=async()=>{
    const result=target.querySelector('[data-check-result]')
    result.textContent='Reading PaymentIntent and charge from Stripe…'
    check.disabled=true
    try {
      const response=await fetch('/api/capture-check',{cache:'no-store',signal:AbortSignal.timeout(30000)})
      if(!response.ok) throw Error()
      const x=await response.json()
      result.innerHTML=pairs([['Read from Stripe',time(x.at)+' IST'],['Status',esc(x.status)],['Capture method',esc(x.method)],
        ['Authorized',money(x.held)],['Captured',money(x.captured)],['Unused authorization',money(x.held-x.captured)],
        ['Still capturable',money(x.remaining)],['PaymentIntent',code(x.paymentId)],['Charge',code(x.charge)]])
    } catch { result.textContent='Unable to verify the test charge. Check the sandbox connection and payment record.' }
    finally { check.disabled=false }
  }
  const select=target.querySelector('[data-ops-run]')
  if(select) select.onchange=()=>{
    selected=select.selectedIndex===0?null:data.runs[select.selectedIndex].id
    show(target,data)
    target.querySelector('[data-ops-run]').focus({preventScroll:true})
  }
  target.querySelector('[data-ops-refresh]').onclick=()=>renderOperations(target,true)
}

export async function renderOperations(target,refresh=false){
  const ticket=++request
  if (!refresh) target.innerHTML='<section class="panel" role="status">Reading the local ledger…</section>'
  target.setAttribute('aria-busy','true')
  try {
    const response=await fetch('/api/operations',{cache:'no-store',signal:AbortSignal.timeout(10000)})
    if(!response.ok) throw Error('Database read failed')
    const data=await response.json()
    if(ticket===request) show(target,data)
  } catch {
    if(ticket!==request) return
    target.innerHTML='<section class="panel"><h2>Operations</h2><p class="notice bad" role="alert">Could not read the local ledger. Check the PackPay server.</p><button type="button">Try again</button></section>'
    target.querySelector('button').onclick=()=>renderOperations(target,true)
  } finally {
    target.removeAttribute('aria-busy')
    if(refresh && ticket===request) target.querySelector('button')?.focus({preventScroll:true})
  }
}
