const byId = id => document.getElementById(id)
const form = byId('order-form')
const input = form.elements
const account = byId('account')
const error = byId('form-error')
const save = byId('save')
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('packpay-account') : null
let sessionId, checkRequest, saveRequest

function readOrder() {
  const kind = input.kind.value
  const sale = kind === 'sales'
  byId('buyer-label').textContent = sale ? 'Buyer (customer)' : 'Buyer (your company)'
  byId('exporter-label').textContent = sale ? 'Exporter (your company)' : 'Exporter (supplier)'
  const grams = field => Math.round(field.valueAsNumber * 1000)
  const orderedG = grams(input.orderedKg)
  const fields = {
    minG: grams(input.minKg), maxG: grams(input.maxKg), invoiceG: grams(input.invoiceKg),
    rateCents: Math.round(input.rate.valueAsNumber * 100)
  }
  for (const key of ['po', 'sku', 'lot', 'seal']) {
    const value = input[key].value.trim()
    input[key].setCustomValidity(/^[a-zA-Z0-9_-]{1,40}$/.test(value) ? '' :
      'Use letters, numbers, hyphens or underscores.')
    fields[key] = value.toUpperCase()
  }
  for (const key of ['buyer', 'exporter', 'product']) {
    const value = input[key].value
    fields[key] = value.trim()
    input[key].setCustomValidity(!fields[key] || /[\p{Cc}\p{Cf}<>]/u.test(value) ?
      'Enter a name without angle brackets or control characters.' : '')
  }

  const {minG, maxG, invoiceG, rateCents} = fields
  input.rate.setCustomValidity(Number.isFinite(rateCents) && !Number.isSafeInteger(rateCents)
    ? 'Enter a smaller rate.' : '')
  for (const [field, weight, target] of [
    [input.minKg, minG], [input.maxKg, maxG, 'ceiling'],
    [input.orderedKg, orderedG, 'order-value'], [input.invoiceKg, invoiceG, 'draft-total']
  ]) {
    field.setCustomValidity('')
    const cents = weight * rateCents / 1000
    if (field.validity.valid && input.rate.validity.valid) {
      if (!Number.isSafeInteger(cents)) field.setCustomValidity('Choose a weight and rate that produce whole cents.')
      else if (cents < 50 || cents > 99_999_999) field.setCustomValidity('The amount must be between $0.50 and $999,999.99.')
      else if (field === input.maxKg && minG > maxG) field.setCustomValidity('The maximum must be at least the minimum.')
      else if (field === input.orderedKg && minG <= maxG && (weight < minG || weight > maxG))
        field.setCustomValidity('Enter an ordered weight between the minimum and maximum.')
    }
    if (target) byId(target).textContent = field.validity.valid && input.rate.validity.valid
      ? currency.format(cents / 100) : '—'
  }
  return {kind, orderedG, fields}
}

function hide() {
  checkRequest?.abort()
  form.hidden = true
  account.textContent = ''
}
function clear() {
  hide()
  saveRequest?.abort()
  sessionId = null
  form.reset()
  error.hidden = true
  error.textContent = ''
  readOrder()
}
function login() {
  clear()
  location.replace('/login?next=%2Fnew')
}

async function verifyAccount() {
  hide()
  byId('loading').hidden = false
  byId('message').textContent = 'Checking your account…'
  byId('retry').hidden = true
  checkRequest = new AbortController()
  const {signal} = checkRequest
  try {
    const response = await fetch('/api/me', {cache: 'no-store', signal})
    if (signal.aborted) return
    if (response.status === 401) return login()
    if (!response.ok) throw Error()
    const user = await response.json()
    if (signal.aborted) return
    if (!user.sessionId || user.role !== 'member') {
      clear()
      location.replace('/orders')
      return
    }
    if (sessionId !== user.sessionId) clear()
    sessionId = user.sessionId
    account.textContent = user.name
    byId('loading').hidden = true
    form.hidden = false
  } catch {
    if (signal.aborted) return
    byId('message').textContent = 'Could not check your account.'
    byId('retry').hidden = false
  }
}

form.addEventListener('input', () => {
  error.hidden = true
  readOrder()
})
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (form.hidden || !sessionId || save.disabled) return
  const order = readOrder()
  if (!form.reportValidity()) return
  save.disabled = true
  save.textContent = 'Saving…'
  error.hidden = true
  saveRequest = new AbortController()
  const {signal} = saveRequest
  try {
    const response = await fetch('/api/orders', {
      method: 'POST', signal,
      headers: {'Content-Type': 'application/json', 'X-PackPay-Session': sessionId},
      body: JSON.stringify(order)
    })
    if (signal.aborted) return
    if (response.status === 401 || response.status === 403) return login()
    const result = await response.json()
    if (signal.aborted) return
    if (response.ok && result.id) {
      clear()
      location.assign('/orders/' + encodeURIComponent(result.id))
      return
    }
    error.textContent = result.error || 'Could not save the order.'
    error.hidden = false
  } catch {
    if (signal.aborted) return
    error.textContent = 'Could not confirm the save. Check My Orders before trying again.'
    error.hidden = false
  } finally {
    save.disabled = false
    save.textContent = 'Save order'
  }
})

byId('retry').onclick = verifyAccount
if (channel) channel.onmessage = () => {
  clear()
  if (!document.hidden) verifyAccount()
}
window.addEventListener('pagehide', clear)
window.addEventListener('pageshow', event => { if (event.persisted) verifyAccount() })
document.addEventListener('visibilitychange', () => document.hidden ? hide() : verifyAccount())
verifyAccount()
