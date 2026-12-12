import { createHmac, randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { API_VERSION, createStripe, integrationLabel, validateIntent, validateSession, verifyEvent } from '../src/stripe.mjs'
import { verify } from '../src/verify.mjs'

const account = 'acct_fixture'
const webhookSecret = 'whsec_' + randomUUID()
const key = ['rk', 'test', randomUUID()].join('_')
const config = { account, key, webhookSecret, appUrl:'http://localhost:4242' }
const metadata = {orderId:'ship_1047', po:'PO-1047', sku:'JER-220', lot:'LOT-9', seal:'SEAL-21'}
const order = {
  ...metadata, id: metadata.orderId, capCents: 1050000, attempt: 1,
  integrationLabel: integrationLabel(), sessionId:'cs_test_example', paymentId:'pi_example',
  approvedCents: 970000, netG:970000, released: true,
}
const customer = {name:'Example', address:{country:'US', state:'NY', line1:'Example', city:'Example', postal_code:'10001'}}
const cs = {
  id:order.sessionId, object:'checkout.session', livemode:false,
  mode:'payment',status:'complete',client_reference_id:order.id,metadata,
  amount_total:order.capCents,currency:'usd',payment_status:'paid',
  payment_intent:order.paymentId,customer_details:customer,
  collected_information:{shipping_details:customer},
}
const open = {...cs,status:'open',payment_intent:null,url:'https://checkout.stripe.com/c/pay/cs_test_example'}
const charge = {
  object:'charge',id:'ch_fixture',payment_intent:order.paymentId,livemode:false,
  currency:'usd',paid:true,captured:true,amount_captured:970000,
  amount_refunded:0,refunded:false,disputed:false,payment_method_details:{type:'card',card:{}},
}
const pi = {
  id:order.paymentId,object:'payment_intent',livemode:false,capture_method:'manual',
  metadata,currency:'usd',amount:order.capCents,amount_received:970000,amount_capturable:0,
  status:'succeeded',latest_charge:charge,
}
const before = Math.floor(Date.now()/1000) + 3600
const authorized = {
  ...pi,status:'requires_capture',amount_received:0,amount_capturable:order.capCents,
  latest_charge:{...charge, captured:false,amount_captured:0,
    payment_method_details:{type:'card',card:{capture_before:before}}},
}

function fixture(...responses) {
  const calls = []
  const stripe = createStripe({...config, fetchImpl:async (url,init) => {
    calls.push({url, ...init, form:Object.fromEntries(new URLSearchParams(init.body))})
    const reply = responses.shift()
    if (!reply) throw new Error('No reply')
    return reply instanceof Response ? reply : Response.json(reply)
  }})
  return {stripe, calls}
}

test('Checkout sets identical shipment metadata, manual capture, billing and US delivery', async () => {
  const {stripe, calls} = fixture(open,open)
  const attempt = {...order, sessionId:null, paymentId:null}
  await stripe.checkout(attempt)
  await stripe.checkout(attempt)
  const {url,method,headers,form} = calls[0]
  assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions')
  assert.equal(method,'POST')
  assert.equal(headers['Stripe-Version'],API_VERSION)
  assert.equal(headers['Idempotency-Key'],'checkout-ship_1047-1')
  assert.equal(calls[0].body,calls[1].body)
  assert.match(form.integration_identifier,/^packpay_[a-z]{8}$/)
  assert.equal(form.mode,'payment')
  assert.equal(form['automatic_tax[enabled]'],'true')
  assert.equal(form['line_items[0][price_data][tax_behavior]'],'inclusive')
  assert.equal(form['line_items[0][price_data][product_data][tax_code]'],'txcd_30080002')
  assert.equal(form['payment_intent_data[capture_method]'],'manual')
  assert.equal(form['name_collection[individual][enabled]'],'true')
  assert.equal(form.billing_address_collection,'required')
  assert.equal(form['shipping_address_collection[allowed_countries][0]'],'US')
  assert.equal(form['line_items[0][price_data][currency]'],'usd')
  assert.equal(form['line_items[0][price_data][unit_amount]'],'1050000')
  assert.equal(form.success_url,'http://localhost:4242/?return=success')
  assert.equal(form.client_reference_id,order.id)
  for (const [k,v] of Object.entries(metadata)) {
    assert.equal(form['metadata['+k+']'],v)
    assert.equal(form['payment_intent_data[metadata]['+k+']'],v)
  }
})

test('only test keys and test objects on the intended direct account', async () => {
  assert.throws(()=>createStripe({...config,key:['sk','live',randomUUID()].join('_')}))
  const {stripe,calls} = fixture({object:'account', id:account},{object:'account',id:'acct_different'},{...cs,livemode:true})
  assert.equal(await stripe.accountId(),account)
  assert.equal(calls[0].url,'https://api.stripe.com/v1/account')
  assert.equal(calls[0].headers['Stripe-Account'],undefined)
  await assert.rejects(stripe.accountId(),/merchant/)
  await assert.rejects(stripe.session(order.sessionId),/mode/)
  await assert.rejects(stripe.session('cs_live_example'))
  await assert.rejects(stripe.intent('pi_other/../'))
  assert.equal(calls.length,3)
})

test('Checkout rejects untrusted redirects, missing addresses and unrelated sessions',async () => {
  const {stripe} = fixture({...open,url:'https://checkout.stripe.com.example.org/'})
  await assert.rejects(stripe.checkout({...order,paymentId:null}),/Hosted Checkout/)
  for (const changes of [
    {customer_details:null},{collected_information:null},{id:'cs_test_unknown'},
    {metadata:{...metadata,seal:'wrong'}},{payment_intent:'pi_other'},{amount_total:970000},
  ]) assert.throws(()=>validateSession({...cs,...changes},order))
})

test('only a complete linked manual card hold supplies a capture deadline', () => {
  assert.equal(validateIntent(authorized,order),before)
  for (const changes of [
    {amount_capturable:970000},{capture_method:'automatic'},{amount_received:1},
    {id:'pi_other'},{currency:'eur'},{metadata:{}},{latest_charge:charge.id},
    {latest_charge:{...authorized.latest_charge,payment_method_details:{type:'card',card:{}}}},
  ]) assert.throws(()=>validateIntent({...authorized,...changes},order))
})

test('capture sends exact approved cents once with durable key',async () => {
  const {stripe,calls} = fixture(pi)
  await assert.rejects(stripe.capture(pi.id,undefined,'key'))
  await assert.rejects(stripe.capture(pi.id,97.5,'key'))
  await assert.rejects(stripe.capture(pi.id,970000,''))
  await stripe.capture(pi.id,970000,'capture-123')
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,'https://api.stripe.com/v1/payment_intents/pi_example/capture')
  assert.equal(calls[0].headers['Idempotency-Key'],'capture-123')
  assert.equal(calls[0].form.amount_to_capture,'970000')
  assert.equal(calls[0].form.final_capture,undefined,'Single-capture payments reject the multicapture flag')
})

test('no blind retry on lost capture response, no echoed API errors',async () => {
  const {stripe,calls} = fixture(null,new Response('sensitive data',{status:400}))
  await assert.rejects(stripe.capture(pi.id,970000,'capture-123'),/Recheck/)
  assert.equal(calls.length,1)
  await assert.rejects(stripe.intent(pi.id),{message:'Stripe request failed (HTTP 400)'})
})

test('expire only open Sessions and cancel only uncaptured authorizations', async () => {
  const {stripe,calls} = fixture(cs,pi,open,{...open,status:'expired'},authorized,{...pi,status:'canceled'})
  await assert.rejects(stripe.expire(cs.id,'expire-1'))
  await assert.rejects(stripe.cancel(pi.id,'cancel-1'))
  await stripe.expire(cs.id,'expire-1')
  await stripe.cancel(pi.id,'cancel-1')
  const writes = calls.filter(c=>c.method==='POST')
  assert.deepEqual(writes.map(w=>w.url),[
    'https://api.stripe.com/v1/checkout/sessions/cs_test_example/expire',
    'https://api.stripe.com/v1/payment_intents/pi_example/cancel',
  ])
})

test('signatures cover exact bytes, tolerate rotation, enforce timestamp, mode and account', () => {
  const event = {id:'evt_example',object:'event',livemode:false,type:'payment_intent.succeeded',data:{object:pi}}
  function signed(payload, delta=0) {
    const raw = Buffer.from(JSON.stringify(payload,null,2))
    const timestamp = Math.floor(Date.now()/1000)+delta
    const digest = createHmac('sha256',webhookSecret).update(timestamp+'.').update(raw).digest('hex')
    return [raw, 't=' + timestamp + ',v1=' + '0'.repeat(64) + ',v1=' + digest, webhookSecret,account]
  }
  assert.deepEqual(verifyEvent(...signed(event)),event)
  const [raw,header] = signed(event)
  assert.throws(()=>verifyEvent(Buffer.from(JSON.stringify(event)),header,webhookSecret,account))
  assert.throws(()=>verifyEvent(raw,header+'X',webhookSecret,account))
  assert.throws(()=>verifyEvent(...signed(event,-305)))
  assert.throws(()=>verifyEvent(...signed(event,305)))
  assert.throws(()=>verifyEvent(...signed({...event,livemode:true})))
  assert.throws(()=>verifyEvent(...signed({...event,account:'acct_other'})))
})

test('independent verification uses only the linked GETs',async () => {
  const {stripe,calls} = fixture(cs,pi)
  const report = await verify(stripe,order)
  assert.equal(report.status,'verified')
  assert.equal(report.checks.length,5)
  assert.deepEqual(calls.map(c=>c.method),['GET','GET'])
  assert.match(calls[1].url,/payment_intents\/pi_example\?expand\[\]=latest_charge$/)
})

test('verification stays pending for missing credentials, incomplete payment or clearance',async () => {
  assert.equal((await verify(null,order)).status,'pending')
  assert.equal((await verify(fixture(cs,authorized).stripe,{...order,released:false})).status,'pending')
  assert.equal((await verify(fixture(cs,pi).stripe,{...order,released:false})).status,'pending')
})

test('verification stops on refund, dispute, overcharge, broken links or net weight mismatch',async () => {
  for (const changes of [
    {amount_refunded:1},{refunded:true},{disputed:true},{amount_captured:1040000},
    {payment_intent:'pi_other'},{livemode:true},{currency:'eur'},
  ]) {
    const {stripe} = fixture(cs,{...pi,latest_charge:{...charge,...changes}})
    assert.equal((await verify(stripe,order)).status,'stop')
  }
  for (const changes of [{approvedCents:960000},{netG:970001},{paymentId:'pi_other'}]) {
    assert.equal((await verify(fixture(cs,pi).stripe,{...order,...changes})).status,'stop')
  }
})
