const $=selector=>document.querySelector(selector)
const form=$('#confirmation')
let token=location.hash.slice(1)
history.replaceState(null,'','/confirm')
const kg=grams=>(grams/1000).toLocaleString('en-US',{maximumFractionDigits:3})+' kg'
const dollars=cents=>(cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'})+' USD'
function clear(){
  token=''
  form.reset()
  $('#review').hidden=true
  $('#quantities').replaceChildren()
  $('#order').textContent='Order confirmation'
  $('h1').textContent='Confirm your decision'
  $('#description').textContent=''
}
function show(data) {
  const {resolution,number,readyG,orderedG,amountCents}=data
  if(!['partial','final','reweigh'].includes(resolution)) throw Error()
  $('#order').textContent='Order '+number
  const decision={
    partial:['Approve partial shipment','Approve the quantity ready now. The remaining quantity will be due later.'],
    final:['Confirm revised quantity','Accept the revised quantity as the final amount of goods for this order.'],
    reweigh:['Request a reweigh','Place this order on hold until the warehouse provides a new weight ticket.']
  }[resolution]
  $('h1').textContent=decision[0]
  $('#description').textContent=decision[1]
  $('button').textContent=decision[0]
  function item(key,value){
    const row=document.createElement('div')
    const label=document.createElement('dt')
    const text=document.createElement('dd')
    label.textContent=key
    text.textContent=value
    row.append(label,text)
    $('#quantities').append(row)
  }
  if(Number.isSafeInteger(orderedG)) item('Ordered',kg(orderedG))
  if(Number.isSafeInteger(readyG)) item(resolution==='final'?'Revised quantity':resolution==='partial'?'Ready now':'Recorded weight',kg(readyG))
  if(resolution==='partial' && Number.isSafeInteger(orderedG) && Number.isSafeInteger(readyG))
    item('Due later',kg(Math.max(0,orderedG-readyG)))
  if(resolution!=='reweigh' && Number.isSafeInteger(amountCents))
    item('Proposed amount',dollars(amountCents))
  $('#review').hidden=false
}

async function send(code){
  $('button').disabled=true
  $('#error').hidden=true
  let error='Unable to check this decision. Please try again.'
  try{
    if(!token) {
      error='Open a valid confirmation link to continue.'
      throw Error()
    }
    const response=await fetch('/api/confirm',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({token,code}),cache:'no-store',redirect:'error'})
    const body=await response.json()
    if(!response.ok) {
      if(response.status===404 || response.status===409) clear()
      error=body.error || 'Unable to verify this decision.'
      throw Error()
    }
    if(!token) return
    if(code===undefined) show(body)
    else if(body.ok) {
      clear()
      $('h1').textContent='Decision recorded'
      $('#description').textContent='You can close this page.'
    } else throw Error()
  } catch {
    if(code===undefined) clear()
    $('#error').textContent=error
    $('#error').hidden=false
  } finally {
    $('button').disabled=false
  }
}
form.onsubmit=e=>{
  e.preventDefault()
  if($('button').disabled) return
  const code=form.elements.code.value
  form.reset()
  send(code)
}
window.addEventListener('pagehide',clear)
send()
