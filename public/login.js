const $=selector=>document.querySelector(selector)
const form=$('#auth')
const params=new URLSearchParams(location.search)
const destination=params.get('next') || ''
const safeNext=/^\/(?:new|orders(?:\/[\w-]+|\?kind=(?:sales|purchase))?)$/.test(destination) ? destination : '/orders'
let register=false
let busy=false

function labels(){
  $('h1').textContent=register?'Create account':'Sign in'
  document.title=$('h1').textContent+' · PackPay'
  $('#description').textContent=register?'Start a private order book for your organization.':
    safeNext==='/new'?'Create a purchase or sales order.':'View your purchase and sales orders.'
  const name=form.elements.name
  name.required=register
  name.disabled=name.parentElement.hidden=!register
  form.elements.password.autocomplete=register?'new-password':'current-password'
  $('#password-hint').hidden=!register
  $('#submit').textContent=(register?'Create account':'Sign in')+(safeNext==='/new'?' and start an order':'')
  $('#intake').hidden=safeNext==='/new'
  $('#intake').textContent=register?'Register and start an order':'Sign in to create an order'
  $('#prompt').textContent=register?'Already registered?':'New to PackPay?'
  $('#switch').textContent=register?'Sign in':'Create account'
}

async function authenticate(action,body,path) {
  if (busy) return
  busy=true
  $('#error').hidden=true
  for(const button of document.querySelectorAll('button')) button.disabled=true
  let error='Unable to reach PackPay. Please try again.'
  try {
    const res=await fetch('/api/'+action,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      cache:'no-store',redirect:'error'
    })
    const result=await res.json()
    if(!res.ok || !result.sessionId) {
      error=result.error || 'Sign-in failed. Please try again.'
      throw Error()
    }
    if(window.BroadcastChannel) {
      const channel=new BroadcastChannel('packpay-account')
      channel.postMessage('signed-in')
      channel.close()
    }
    location.replace(path)
  } catch {
    $('#access').hidden=false
    labels()
    $('#error').textContent=error
    $('#error').hidden=false
    for(const button of document.querySelectorAll('button')) button.disabled=false
    busy=false
  }
}

$('#switch').onclick=()=>{
  register=!register
  $('#error').hidden=true
  form.elements.password.value=''
  labels()
  form.querySelector('input:enabled').focus()
}
form.onsubmit=e=>{
  e.preventDefault()
  const body=Object.fromEntries(new FormData(form))
  authenticate(register?'register':'login',body,e.submitter?.value==='/new'?'/new':safeNext)
}
window.addEventListener('pagehide',()=>form.reset())
labels()
if(location.hash.startsWith('#desk=')){
  const token=location.hash.slice(6)
  history.replaceState(null,'','/login')
  $('#access').hidden=true
  $('#description').textContent='Opening the operator desk…'
  authenticate('desk',{token},'/desk')
}
