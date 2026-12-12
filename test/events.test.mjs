import {deskCookie} from '../scripts/access.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID,createHmac } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { start } from '../server.mjs'
import { basis } from '../src/review.mjs'

test('local classifier recognizes held-out terms and abstains on ambiguity',()=>{
  assert.equal(basis('weight net of all packing and pallets'),'net')
  assert.equal(basis('gross shipping mass includes packaging'),'gross')
  assert.equal(basis('net or gross'),'uncertain')
  assert.equal(basis('bill according to agreement'),'uncertain')
})

async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'pp-events-'))
  const webhookSecret='whsec_'+randomUUID()
  const address={city:'New York',postal_code:'10001',country:'US',line1:'Demo',state:'NY'}
  const customer={name:'Example',address}
  const captured=[],usage=[]
  let meta, app, status='open', loseResponse=false
  const pi=()=>{
    const paid=status==='succeeded'
    return {object:'payment_intent',livemode:false,id:'pi_link',currency:'usd',metadata:meta,
      status,capture_method:'manual',amount:1050000,amount_received:paid?970000:0,amount_capturable:paid?0:1050000,
      latest_charge:{object:'charge',id:'ch_link',payment_intent:'pi_link',currency:'usd',livemode:false,
        paid:true,captured:paid,amount_captured:paid?970000:0,amount_refunded:0,disputed:false,refunded:false,
        payment_method_details:{type:'card',card:{capture_before:Math.floor(Date.now()/1000)+7200}}}}
  }
  const cs=()=>({id:'cs_test_123',object:'checkout.session',currency:'usd',amount_total:1050000,
    metadata:meta,client_reference_id:meta.orderId,livemode:false,mode:'payment',status:status==='open'?'open':'complete',
    url:'https://checkout.stripe.com/c/pay/cs_test_123',payment_intent:status==='open'?null:'pi_link',
    payment_status:status==='succeeded'?'paid':'unpaid',customer_details:customer,collected_information:{shipping_details:customer}})
  async function fetchImpl(url,options) {
    const path=new URL(url).pathname
    const form=new URLSearchParams(options.body)
    if(path==='/v1/account')return Response.json({id:'acct_mock',object:'account'})
    if(path==='/v1/checkout/sessions'){
      meta=Object.fromEntries(['orderId','po','lot','sku','seal'].map(k=>[k,form.get('metadata['+k+']')]))
      return Response.json(cs())
    }
    if(path==='/v1/checkout/sessions/cs_test_123')return Response.json(cs())
    if(path==='/v1/payment_intents/pi_link')return Response.json(pi())
    if(path==='/v1/payment_intents/pi_link/capture'){
      captured.push([form.get('amount_to_capture'),options.headers['Idempotency-Key']])
      status='succeeded'
      if(loseResponse)throw Error('Lost response')
      return Response.json(pi())
    }
    if(url==='https://api.metronome.com/v1/ingest'){
      usage.push(JSON.parse(options.body))
      return new Response('',{status:usage.length===1?503:200})
    }
    throw Error('Unexpected request')
  }
  const open=()=>start({dir,mode:'sandbox',port:0,appUrl:'http://localhost:4242',fetchImpl,webhookSecret,
    key:['rk','test',randomUUID()].join('_'),customerId:'test-mark',meterToken:'fake'})
  app=await open()
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const cookie=await deskCookie(app.url,dir,'sandbox')
  const get=async(path='/api/state')=>(await fetch(app.url+path,{headers:{cookie}})).json()
  const act=async(action,valid=true)=>{
    const res=await fetch(app.url+'/api/action',{method:'POST',headers:{cookie,origin:app.url,'content-type':'application/json'},
      body:JSON.stringify({action,version:(await get()).version,amountCents:1050000})})
    assert.equal(res.ok,valid,action+' returned '+res.status)
    return res.json()
  }
  async function event(id,type,obj,offset=0,valid=true) {
    const body=JSON.stringify({object:'event',livemode:false,id:'evt_'+id,type,data:{object:obj}})
    const ts=Math.floor(Date.now()/1000)+offset
    const digest=createHmac('sha256',webhookSecret).update(ts+'.'+body).digest('hex')
    const res=await fetch(app.url+'/webhook',{method:'POST',body,headers:{'Stripe-Signature':'t='+ts+',v1='+(valid?digest:'invalid')}})
    await res.text()
    return res.status
  }
  async function wait(predicate) {
    for(let n=0;n<80;n++){
      const s=await get()
      if(predicate(s))return s
      await pause(50)
    }
    assert.fail('No expected event transition')
  }
  const s=await act('accept')
  assert.equal(s.payment.status,'open')
  assert.equal(s.checkoutUrl,cs().url)
  await fetch(app.url+'/?return=success')
  assert.equal((await get()).release,null)
  status='requires_capture'
  const success=(id,fields={},offset,valid)=>event(id,'payment_intent.succeeded',{...pi(),...fields},offset,valid)
  async function authorize(){
    await event('authorized','payment_intent.amount_capturable_updated',pi())
    await wait(s=>s.payment.status==='requires_capture')
    await event('completed','checkout.session.completed',cs())
    await wait(s=>s.audit.some(e=>e.detail.includes('evt_completed')))
    for(const action of ['ticket','revise','approve'])await act(action)
  }
  return {act,get,wait,success,authorize,captured,usage,
    external(){status='succeeded'}, lose(){loseResponse=true},
    restart:async()=>{await app.close();app=await open()},
    delayed:()=>event('late','payment_intent.amount_capturable_updated',pi())}
}

test('a signed event is required even after capture, one fee survives replay and a provider outage', async t=>{
  const f=await fixture(t)
  await f.authorize()
  const pending=await f.act('capture')
  assert.equal(pending.release,null)
  assert.equal(f.captured[0][0],'970000')
  assert.equal(await f.success('stale',{},-700),400)
  assert.equal(await f.success('bad',{},0,false),400)
  await f.act('pickup',false)
  assert.equal((await f.get('/api/verify')).status,'pending')
  assert.equal(await f.success('paid'),200)
  const released=await f.wait(s=>s.usage?.status==='retry')
  assert.ok(released.release)
  await f.restart()
  await f.act('retryUsage')
  assert.deepEqual(f.usage[0],f.usage[1])
  assert.equal(f.usage[0][0].properties.checks,1)
  assert.equal(f.usage[0][0].event_type,'shipment_checked')
  await f.success('paid')
  await f.success('also_paid')
  await f.delayed()
  const final=await f.wait(s=>s.audit.some(e=>e.detail.includes('evt_late')))
  assert.equal(final.release.id,released.release.id)
  assert.equal(final.usage.status,'accepted')
  assert.equal(final.payment.status,'succeeded')
  assert.equal(f.usage.length,2)
  assert.equal((await f.get('/api/verify')).status,'verified')
})

test('signed wrong amount freezes clearance and usage',async t=>{
  const f=await fixture(t)
  await f.authorize()
  await f.act('capture')
  await f.success('wrong',{amount_received:1040000})
  const held=await f.wait(s=>s.exception)
  assert.equal(held.release,null)
  assert.equal(held.usage,null)
  await f.act('pickup',false)
})

test('external charge without a persisted instruction cannot release',async t=>{
  const f=await fixture(t)
  await f.authorize()
  f.external()
  await f.success('external')
  const held=await f.wait(s=>s.exception)
  assert.equal(held.release,null)
  assert.equal(held.instruction,null)
  assert.equal(f.usage.length,0)
})

test('lost capture response is reconciled by GET without charging again',async t=>{
  const f=await fixture(t)
  await f.authorize()
  f.lose()
  assert.equal((await f.act('capture')).payment.status,'rechecking')
  await f.restart()
  assert.equal((await f.act('refresh')).payment.status,'pending')
  await f.act('capture',false)
  await f.success('paid')
  await f.wait(s=>s.release)
  assert.equal(f.captured.length,1)
})
