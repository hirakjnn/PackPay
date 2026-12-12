const $ = selector => document.querySelector(selector)
const tabs = [...document.querySelectorAll('[role="tab"]')]
const panel = $('#orders')
const message = $('#message')
const account = $('#account')
const logout = $('#logout')
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('packpay-account') : null
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[c]))
const kg = grams => Number.isFinite(grams)
  ? (grams / 1000).toLocaleString('en-US', { maximumFractionDigits:3 }) + ' kg' : '—'
const amount = (cents,currency) => Number.isFinite(cents)
  ? (cents / 100).toLocaleString('en-US',{ minimumFractionDigits:2,maximumFractionDigits:2 })+' '+escape(currency.toUpperCase()) : '—'
const day = new Intl.DateTimeFormat('en-US',{year:'numeric',month:'short',day:'numeric'})
const hour = new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZoneName:'short'})
function stamp(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—'
  const d = new Date(iso)
  return `<time datetime="${d.toISOString()}">${day.format(d)} <span>${hour.format(d)}</span></time>`
}

function details(o) {
  const pairs = rows => '<dl class="pairs">'+rows.map(([key,value]) =>
    `<div><dt>${key}</dt><dd>${value}</dd></div>`).join('')+'</dl>'
  const quantities = [['Ordered',o.orderedG],['Ready',o.readyG],['Shipped',o.shippedG],['Remaining',o.remainingG]]
    .filter(([,grams])=>Number.isFinite(grams)).map(([label,grams])=>[
      label,kg(grams)+(label==='Remaining' && o.balanceLabel && o.balanceLabel!=='Remaining'
        ? '<small>'+escape(o.balanceLabel)+'</small>':'')
    ])
  const activity = [...o.history].reverse()
  return `<div>
    ${quantities.length ? '<h3>Quantities</h3>'+pairs(quantities) : ''}
    <h3>Payment</h3>
    ${pairs([['Authorized',amount(o.authorizedCents,o.currency)],['Collected',amount(o.collectedCents,o.currency)]])}
  </div>
  <div><h3>Order history</h3>
    ${activity.length ? '<ol class="history">'+activity.map(e=>
      `<li>${escape(e.text)}${stamp(e.at)}</li>`).join('')+'</ol>' : '<p class="muted">No updates yet.</p>'}
  </div>`
}

function row(order,index,expanded) {
  const open = expanded?.id===order.id
  const o = open ? expanded : order
  return `<article class="order-record">
    <h2><button type="button" class="order-summary" aria-controls="record-${index}" aria-expanded="${open}"
      data-id="${escape(o.id)}">
      <strong>${escape(o.number)}</strong>
      <span class="counterparty">${escape(o.counterparty)}</span>
      <span class="order-number order-quantity">${kg(o.orderedG)}</span>
      <span class="order-number order-amount">${amount(o.amountCents,o.currency)}</span>
      <span class="order-status">${escape(o.status)}</span>
      <span class="order-date"><span class="caption">Updated </span>${stamp(o.updatedAt)}</span>
      <span class="chevron" aria-hidden="true"></span>
    </button></h2>
    <div class="order-detail" id="record-${index}"${open?'':' hidden'}>${open?details(o):''}</div>
  </article>`
}

function render(kind,orders,expanded) {
  if (!orders.length) {
    panel.innerHTML=`<p class="order-empty muted">
      <svg aria-hidden="true" width="46" height="50" viewBox="0 0 46 50" fill="none" stroke="currentColor" stroke-width="1.4">
        <path d="M7 8H3v40h31v-4M10 2v39h32V12L32 2H10Zm22 0v10h10M16 17h20m-20 6h20m-20 6h12" />
      </svg>
      You haven’t created any ${kind==='sales'?'sales':'purchase'} orders yet</p>`
    return
  }
  panel.innerHTML=`<div class="columns" aria-hidden="true">
      <span>Order</span><span>${kind==='purchase'?'Supplier':'Customer'}</span>
      <span class="order-number">Quantity</span><span class="order-number">Amount</span>
      <span>Status</span><span>Last update</span>
    </div>`+orders.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))
      .map((o,i)=>row(o,i,expanded)).join('')
}

let viewer,stream,controller,retry,poll
let kind = new URLSearchParams(location.search).get('kind')==='sales' ? 'sales' : 'purchase'
const listPath = k => k==='sales' ? '/orders?kind=sales' : '/orders'
function select(k) {
  kind=k
  panel.setAttribute('aria-labelledby',k)
  for (const tab of tabs) {
    tab.setAttribute('aria-selected',String(tab.id===k))
    tab.tabIndex=tab.id===k ? 0 : -1
  }
}
function announce(text='') {
  message.textContent=text
  message.hidden=!text
}

// No personal data is written to web storage or history state. An obsolete
// account's outstanding reads and event listeners must never repaint this tab.
function clear() {
  controller?.abort()
  clearTimeout(retry)
  clearInterval(poll)
  poll=null
  stream?.close()
  viewer=stream=controller=null
  account.textContent=''
  panel.replaceChildren()
  announce()
}
function resetAccount() {
  clear()
  select('purchase')
  history.replaceState(null,'','/orders')
  if (!document.hidden) refresh()
}
function listen() {
  if (viewer?.pollSeconds || !window.EventSource) {
    poll ??= setInterval(()=>refresh(),1000*(viewer?.pollSeconds||15))
    return
  }
  if (stream) return
  const source=stream=new EventSource('/api/orders/events')
  source.onmessage=e=>{
    if (source!==stream) return
    if (e.data==='signed-out') resetAccount()
    else if (e.data==='changed') refresh()
  }
  source.onerror=()=>{
    if (source!==stream) return
    clear()
    retry=setTimeout(refresh,1500)
  }
}

async function refresh(focusId) {
  clearTimeout(retry)
  if (document.hidden || logout.disabled) return
  controller?.abort()
  controller=new AbortController()
  const {signal}=controller
  async function read(url) {
    const response=await fetch(url,{signal,cache:'no-store'})
    if (response.status===401) throw Error('session')
    if (response.status===404) return null
    if (!response.ok) throw Error('offline')
    return response.json()
  }
  panel.setAttribute('aria-busy','true')
  try {
    const me=viewer || await read('/api/me')
    if (signal.aborted) return
    viewer=me
    account.textContent=me.name
    listen()
    const direct=location.pathname.match(/^\/orders\/([^/]+)\/?$/)?.[1]
    const detail=direct ? await read('/api/orders/'+direct) : null
    if (signal.aborted) return
    if (detail && detail.sessionId!==me.sessionId) return resetAccount()
    if (detail) select(detail.order.kind)
    const result=await read('/api/orders?kind='+kind)
    if (signal.aborted) return
    if (result.sessionId!==me.sessionId) return resetAccount()
    const open=detail && result.orders.some(o=>o.id===detail.order.id) ? detail.order : null
    announce(direct && !open ? 'Order unavailable.' : '')
    const focus=typeof focusId==='string' ? focusId : document.activeElement?.dataset.id
    render(kind,result.orders,open)
    panel.setAttribute('aria-busy','false')
    if (focus) [...panel.querySelectorAll('button')].find(b=>b.dataset.id===focus)?.focus({preventScroll:true})
    if (open && focusId===true) panel.querySelector('[aria-expanded="true"]')?.closest('article').scrollIntoView()
  } catch (error) {
    if (signal.aborted) return
    clear()
    if (error.message==='session') {
      location.replace('/login?next='+encodeURIComponent(location.pathname+location.search))
      return
    }
    announce('Unable to load your orders. Reconnecting…')
    retry=setTimeout(refresh,4000)
  }
}

for (const tab of tabs) {
  tab.onclick=()=>{
    if (tab.id===kind && location.pathname==='/orders') return
    select(tab.id)
    panel.replaceChildren()
    history.pushState(null,'',listPath(kind))
    refresh()
  }
  tab.onkeydown=e=>{
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
    e.preventDefault()
    const next=e.key==='Home'?tabs[0]:e.key==='End'?tabs[1]:tabs.find(t=>t!==tab)
    next.focus()
    next.click()
  }
}
panel.onclick=e=>{
  const button=e.target.closest('button[data-id]')
  if (!button) return
  const open=button.getAttribute('aria-expanded')==='true'
  const id=button.dataset.id
  history.replaceState(null,'',open?listPath(kind):'/orders/'+encodeURIComponent(id))
  refresh(id)
}
logout.onclick=async()=>{
  logout.disabled=true
  clear()
  try {
    const result=await fetch('/api/logout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
    if (!result.ok && result.status!==401) throw Error()
    channel?.postMessage('logout')
    location.replace('/login')
  } catch {
    announce('Could not sign out. Check your connection and try again.')
    logout.disabled=false
  }
}
if (channel) channel.onmessage=resetAccount
window.addEventListener('pagehide',clear)
window.addEventListener('pageshow',e=>{if(e.persisted)refresh(true)})
window.addEventListener('popstate',()=>{
  select(new URLSearchParams(location.search).get('kind')==='sales'?'sales':'purchase')
  panel.replaceChildren()
  refresh(true)
})
document.addEventListener('visibilitychange',()=>document.hidden?clear():refresh(true))
select(kind)
refresh(true)
