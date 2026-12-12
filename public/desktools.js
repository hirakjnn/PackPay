// The operator reads the queue on demand. Only form submissions can request calls.
const root=document.querySelector('#desktools')
const el=selector=>root.querySelector(selector)
const kg=g=>(g/1000).toLocaleString('en-US')+' kg'
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('packpay-account'):null
let busy=false, generation=0, refreshQueued=false, lastQueue='', lastCall=''

root.innerHTML=`<div class="desk-line">
  <details><summary aria-controls="desk-panel">Order queue &amp; buyer calls <small>Set up automatic calls with Vapi</small></summary></details>
  <button type="button" class="link" data-sign-out>Sign out</button>
</div>
<div class="desk-body panel compact" id="desk-panel" hidden>
  <section class="desk-queue">
    <div class="row"><h3>Order queue</h3><button type="button" class="link" data-refresh>Refresh</button></div>
    <div data-queue-list></div>
  </section>
  <section class="desk-call" aria-label="Buyer calls"></section>
</div>
<p role="status" class="fine" data-desk-message hidden></p>`

const details=el('details'), list=el('[data-queue-list]'), panel=el('.desk-call'), message=el('[data-desk-message]')
function note(text='',failure=false) {
  message.hidden=!text
  message.classList.toggle('bad',failure)
  message.textContent=text
}
function clear() {
  generation++
  lastQueue=lastCall=''
  list.replaceChildren()
  panel.replaceChildren()
  note()
}
async function request(url,body) {
  const result=await fetch(url,{
    method:body?'POST':'GET',cache:'no-store',redirect:'error',
    headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined
  })
  if (result.status===401) {
    clear()
    location.replace('/login')
    throw Error('Please sign in again.')
  }
  const data=await result.json()
  if(!result.ok) throw Error(data.error||'Could not complete the request.')
  return data
}
function callState(call) {
  const response=({final:'final quantity',partial:'partial shipment',reweigh:'a reweigh'})[call?.resolution]
  return ({
    starting:'Vapi is processing the call request.',
    pending:'Waiting for the buyer to respond.',
    unanswered:'No answer. Check call history before trying again.',
    failed:'The call failed. Check Vapi before trying again.',
    review:'Call outcome uncertain. Review the Vapi call log before taking further action.',
    response:'The buyer selected '+(response||'a resolution')+'. Separate confirmation is required.',
    confirmed:'The buyer confirmed '+(response||'the decision')+'.'
  })[call?.status] || 'No call recorded for this revision.'
}
function render({queue,current,call,configured,armed,canDial,canArm}) {
  // Live changes to the queue must not erase a consent form or a current invitation.
  const queueKey=JSON.stringify(queue)
  if(lastQueue!==queueKey) {
    list.innerHTML=queue.length?queue.map((order,i)=>`
      <div class="row"><div><strong>${esc(order.number)}</strong> · ${esc(order.kind)}<p class="fine">${esc(order.product)}</p></div>
        <button type="button" data-open-order="${i}">Open order</button></div>`).join(''):
      '<p class="fine">No orders in the queue.</p>'
    for (const btn of list.querySelectorAll('[data-open-order]')) {
      btn.onclick=()=>submit({action:'activate',id:queue[Number(btn.dataset.openOrder)].id})
    }
    lastQueue=queueKey
  }
  const callKey=JSON.stringify([current,call,configured,armed,canArm,canDial])
  if(lastCall===callKey) return
  if(!lastCall || call) note()
  lastCall=callKey
  if(!current) {
    panel.textContent='Open an order to set up a buyer call.'
    return
  }
  const available=Number.isSafeInteger(current?.orderedG) && current.orderedG>0
  const measured=Number.isSafeInteger(current?.readyG) && current.readyG>0
  const short=available && measured && current.readyG<current.orderedG
  const dial=canDial && configured && short && !armed && (!call || ['failed','unanswered'].includes(call.status))
  const arm=canArm && configured && available && !armed && !short && !call
  panel.innerHTML=`
    <div class="row">
      <h3>Buyer call · ${esc(current.number)}</h3>
      <span class="status ${configured?'ok':'warn'}">${configured?'Vapi settings present':'Vapi disabled'}</span>
    </div>
    <p>${available?kg(current.orderedG)+' ordered'+(measured?' · '+kg(current.readyG)+' ready':''):
      'This order has no original quantity. Open an order with an ordered weight to set up a call.'}</p>
    ${call?'<p class="desk-result" role="status">'+esc(callState(call))+'</p>':''}
    ${configured?'':`<div class="desk-setup">
      <h4>Set up automatic buyer calls</h4>
      <p>Vapi can call once when the next verified weight falls short within 24 hours of setup.</p>
      <p class="fine">Use sandbox mode. Add the Vapi private key, assistant ID, phone number ID and webhook secret on the server. Restart PackPay after setup.</p>
      <details><summary>Server settings</summary>
        <p>In the private <code>sandbox.env</code> file, set <code>VAPI_API_KEY</code>, <code>VAPI_ASSISTANT_ID</code>, <code>VAPI_PHONE_NUMBER_ID</code> and <code>VAPI_WEBHOOK_SECRET</code>.</p>
        <p>Configure the assistant and its keypad tool to send authenticated events to the public HTTPS route for <code>/webhooks/vapi</code>. See <strong>VAPI.md</strong> in the project folder.</p>
      </details>
    </div>`}
    ${armed?`<div class="desk-result">
      <h4>One automatic call enabled</h4>
      <p>The next verified short weight on this order can trigger one call. Permission expires 24 hours after setup.</p>
      <button type="button" data-disarm>Cancel automatic call</button>
    </div>`:''}
    ${arm||dial?`<form autocomplete="off">
        <h4>${dial?'Call about the short shipment':'Set up one automatic call'}</h4>
        <p>${dial?'A short weight is already on file. Vapi will call immediately after you confirm.':
          'While the payment hold is active, Vapi can call once on the next verified short weight within 24 hours.'} Calls may incur charges.</p>
        <label>Buyer phone with country code<input name="number" type="tel" autocomplete="off" placeholder="+ country code and number" required maxlength="16" pattern="[+][1-9][0-9]{7,14}"></label>
        <label class="check"><input name="consent" type="checkbox" required>I confirm the buyer agreed to receive ${dial?'this call':'one automatic call for this order'}.</label>
        <button class="primary" type="submit">${dial?'Call buyer now':'Enable one automatic call'}</button>
      </form>`:''}
    ${configured && available && !call && !armed && !arm && !dial?'<p class="fine">Calling is unavailable at this stage of the order.</p>':''}
    <p class="fine">The buyer confirms a keypad choice separately on this computer. Approval links work only on this local server.</p>
    ${call?.status==='response'?'<button type="button" data-invite>Create approval link and code</button>':''}
    <div data-invitation></div>`
  const form=el('form')
  if(form) form.onsubmit=e=>{
    e.preventDefault()
    if (busy || !form.elements.consent.checked) return
    const number=form.elements.number.value
    const action=dial?'call':'arm'
    const question=dial?'Place a Vapi call now':'Enable one Vapi call on the next verified short weight within 24 hours'
    if (!confirm(question+' for '+current.number+' to '+number+'?')) return
    form.reset()
    submit({action,id:current.id,revision:current.revision,number,consent:true})
  }
  const disarm=el('[data-disarm]')
  if(disarm) disarm.onclick=()=>submit({action:'disarm',id:current.id,revision:current.revision})
  const invite=el('[data-invite]')
  if(invite) invite.onclick=()=>submit({action:'invite',id:current.id,revision:current.revision})
}

async function refresh(automatic=false) {
  if (!details.open) return
  if (busy) {refreshQueued=true;return}
  const ticket=++generation
  if(!lastQueue) list.textContent='Reading orders…'
  if(!automatic) note()
  try {
    const data=await request('/api/desk-tools')
    if(ticket===generation) render(data)
  } catch(err) {
    if(ticket===generation) {clear();note(err.message,true)}
  }
}
async function submit(body) {
  if(busy) return
  const ticket=++generation
  busy=true
  root.querySelectorAll('button:enabled').forEach(b=>{b.disabled=true;b.dataset.deskBusy='true'})
  note('Saving…')
  try {
    const data=await request('/api/desk-tools',body)
    if(body.action==='activate') return location.reload()
    if(ticket!==generation) return
    if(body.action==='invite') {
      const target=el('[data-invitation]')
      target.innerHTML='<p>Open this link in a private window on this computer. Give the buyer the code separately. It expires in 10 minutes.</p><label>Local approval link<input readonly></label><label>One-time code<input readonly></label>'
      const [link,code]=target.querySelectorAll('input')
      link.value=data.url
      code.value=data.code
      el('[data-invite]').hidden=true
      link.focus()
      link.select()
      note()
      return
    }
    refreshQueued=true
    note(body.action==='disarm'?'Automatic call canceled.':'')
  } catch(err) {
    if(ticket===generation) {
      if(body.action==='call') refreshQueued=true
      note(err.message,true)
    }
  } finally {
    busy=false
    root.querySelectorAll('[data-desk-busy]').forEach(b=>{b.disabled=false;delete b.dataset.deskBusy})
    if(refreshQueued) {
      refreshQueued=false
      await refresh(true)
    }
  }
}

details.ontoggle=()=>{
  el('.desk-body').hidden=!details.open
  if(details.open) refresh()
  else clear()
}
el('[data-refresh]').onclick=()=>refresh()
window.addEventListener('desk-update',()=>refresh(true))
el('[data-sign-out]').onclick=async()=>{
  clear()
  try {
    await request('/api/logout',{})
    channel?.postMessage('signed-out')
    location.replace('/login')
  } catch(err) {note(err.message,true)}
}
channel?.addEventListener('message',()=>{clear();location.replace('/login')})
window.addEventListener('pagehide',clear)
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload()})
