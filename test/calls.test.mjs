import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { workflow } from '../src/workflow.mjs'
import { tracker } from '../src/tracker.mjs'
import { calls } from '../src/calls.mjs'
import { createVapi } from '../src/vapi.mjs'

const number = '+12025550199'
const origin = 'https://packpay.invalid'
const fields = {
  po:'PO-CALL', sku:'JER-220', lot:'LOT-9', seal:'SEAL-21',
  product:'Cotton jersey', buyer:'Apparel', exporter:'Mills',
  minG:950000, maxG:1050000, rateCents:1000, invoiceG:1040000
}

// Exercise the real ledger, signed scale, tracker and Vapi payload parser.
// Only the payments simulator and an in-memory Vapi stub can receive requests.
async function setup(t, respond) {
  const blocked = t.mock.method(globalThis,'fetch',()=>assert.fail('Unexpected fetch'))
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const dir = await mkdtemp(join(tmpdir(),'packpay-calls-'))
  const flow = await workflow({dir,mode:'rehearsal'})
  t.after(async ()=>{
    flow.db.close()
    await rm(dir,{recursive:true,force:true,maxRetries:3})
    assert.equal(blocked.mock.callCount(),0)
  })
  const requests = []
  const assistantId = 'assistant_1', phoneNumberId = 'line_1'
  const vapi = createVapi({
    apiKey:'mock', assistantId, phoneNumberId, webhookSecret:'mock-secret',
    fetchImpl: async (_,init)=>{
      requests.push(JSON.parse(init.body))
      return respond ? respond() : Response.json({id:'call_'+requests.length})
    }
  })
  const owner = {orgId:'org',userId:'operator'}
  const orders = tracker(flow.db,()=>{})
  const phone = calls(flow.db,orders,vapi,dir,()=>{})
  const {id} = orders.submit(owner,{kind:'purchase',fields,orderedG:1000000}).order
  flow.activate(orders.draft(id))
  const detail = ()=>orders.detail(owner,id)
  const act = (action,args={})=>{
    t.mock.timers.tick(100)
    return flow.action({action,version:flow.db.version,...args})
  }
  const weigh = (args={})=>act('ticket',{grossG:1040000,tareG:70000,...args})
  const desk = (action,args={})=>phone.action({action,id,consent:true,revision:phone.info().current.revision,...args},origin)
  const invite = async ()=>{
    const {url,code} = await desk('invite')
    const link = new URL(url)
    assert.equal(link.origin+link.pathname,origin+'/confirm')
    assert.match(code,/^\d{6}$/)
    assert.ok(link.hash && !link.search)
    return {token:link.hash.slice(1),code}
  }
  function event(choice, index=0) {
    t.mock.timers.tick(100)
    const call = {id:'call_'+(index+1),assistantId,phoneNumberId,assistantOverrides:requests[index].assistantOverrides}
    const message = {call,timestamp:Date.now(),type:'end-of-call-report'}
    if(choice) {
      message.type = 'tool-calls'
      message.toolCallList = [{type:'function',id:'tool_'+index,function:{name:'record_resolution',arguments:{choice}}}]
    }
    return vapi.event(Buffer.from(JSON.stringify({message})),{authorization:'Bearer mock-secret'})
  }
  return {flow,orders,owner,phone,requests,detail,act,weigh,desk,invite,event}
}

test('one automatic attempt for the next verified short ticket, even with simultaneous processing and repeated reads',async t=>{
  const {flow,orders,owner,phone,requests,detail,act,weigh,desk} = await setup(t)
  await desk('arm',{number})
  assert.equal(phone.info().armed,true)
  await assert.rejects(desk('arm',{number}),{httpStatus:409})
  await act('accept')
  await phone.processPlan()
  await weigh({tamper:true})
  assert.equal(flow.state().order.ticket.verified,false)
  await phone.processPlan()
  await weigh({grossG:1070000})
  await phone.processPlan()
  assert.equal(requests.length,0)
  await weigh()
  assert.equal(flow.state().order.ticket.verified,true)
  assert.equal(detail().readyG,970000)
  assert.equal(detail().remainingG,30000)
  assert.equal(detail().balanceLabel,'Awaiting a decision')
  assert.equal(orders.list(owner,'purchase')[0].readyG,970000)
  assert.equal(requests.length,0)
  await Promise.all([phone.processPlan(),phone.processPlan()])
  assert.equal(phone.info().armed,false)
  assert.equal(phone.info().call.status,'pending')
  assert.equal(detail().status,'Waiting for buyer confirmation.')
  assert.equal(requests[0].customer.number,number)
  assert.deepEqual(requests[0].assistantOverrides.variableValues,{
    orderId:detail().id,revision:3,po:fields.po,readyKg:'970',orderedKg:'1000'
  })
  await assert.rejects(desk('call',{number}),{httpStatus:409})
  await assert.rejects(desk('invite'),{httpStatus:409})
  await phone.processPlan()
  await weigh({grossG:1050000})
  await phone.processPlan()
  assert.equal(phone.info().call,null)
  assert.equal(requests.length,1)
})

test('phone choice requires a separate code, then partial shipment, verified payment and pickup remain distinct',async t=>{
  const {flow,phone,requests,detail,act,weigh,desk,invite,event} = await setup(t)
  await desk('arm',{number})
  await act('accept')
  await weigh()
  await phone.processPlan()
  const response = event('2')
  assert.equal(phone.callback({...response,callId:'other'}),false)
  assert.equal(phone.callback({...response,revision:2}),false)
  assert.equal(phone.callback(response),true)
  assert.equal(phone.callback(response),true)
  assert.equal(phone.callback(event('1')),false)
  assert.equal(detail().history.filter(h=>h.text.startsWith('Response received.')).length,1)
  assert.equal(detail().status,'Response received. Confirmation pending.')
  const {token,code} = await invite()
  assert.deepEqual(phone.confirm({token}),{
    resolution:'partial',number:fields.po,readyG:970000,orderedG:1000000,amountCents:970000
  })
  assert.throws(()=>phone.confirm({token,code:'000000'}),{httpStatus:400})
  assert.equal(detail().balanceLabel,'Awaiting a decision')
  assert.deepEqual(phone.confirm({token,code}),{ok:true})
  assert.throws(()=>phone.confirm({token,code}),{httpStatus:404})
  assert.equal(phone.callback(response),true)
  await assert.rejects(desk('call',{number}),{httpStatus:409})
  assert.deepEqual(phone.info().call,{status:'confirmed',resolution:'partial'})
  const partial = detail()
  assert.equal(partial.status,'Partial shipment approved.')
  assert.equal(partial.balanceLabel,'Due later')
  assert.equal(partial.remainingG,30000)
  assert.equal(partial.shippedG,0)
  assert.equal(partial.authorizedCents,1050000)
  assert.equal(partial.collectedCents,0)
  assert.equal(flow.state().order.approval,null)
  assert.equal(flow.state().instruction,null)
  assert.ok(!JSON.stringify(partial).includes(number))
  assert.ok(!JSON.stringify(partial).includes(token))

  await act('revise')
  await act('approve')
  assert.equal(detail().status,'Vendor approved. Payment verification pending.')
  await act('capture')
  assert.equal(flow.state().payment.amountReceived,970000)
  assert.equal(detail().collectedCents,0)
  t.mock.timers.tick(1000)
  await flow.tick()
  assert.equal(detail().collectedCents,970000)
  assert.equal(detail().shippedG,0)
  await act('replay')
  await flow.tick()
  assert.equal(detail().history.filter(h=>h.text.startsWith('Payment verified.')).length,1)
  assert.equal(detail().history.filter(h=>h.text.startsWith('Partial shipment approved.')).length,1)
  await act('pickup')
  assert.equal(detail().shippedG,970000)
  assert.equal(detail().remainingG,30000)
  assert.equal(detail().balanceLabel,'Due later')
  assert.equal(requests.length,1)
})

test('confirmation codes expire, lock after five errors and cannot follow a replacement weight',async t=>{
  const {phone,detail,act,weigh,desk,invite,event} = await setup(t)
  await act('accept')
  await weigh()
  await assert.rejects(desk('arm',{number}),{httpStatus:409})
  await desk('call',{number})
  const response = event('1')
  assert.equal(phone.callback(response),true)
  const locked = await invite()
  for(let i=0;i<5;i++) assert.throws(()=>phone.confirm({...locked,code:'000000'}),{httpStatus:400})
  assert.throws(()=>phone.confirm(locked),{httpStatus:404})
  const expired = await invite()
  t.mock.timers.tick(601000)
  assert.throws(()=>phone.confirm(expired),{httpStatus:404})
  const old = await invite()
  const fresh = await invite()
  assert.throws(()=>phone.confirm(old),{httpStatus:404})
  await weigh({grossG:1050000})
  await assert.rejects(desk('call',{number,revision:1}),{httpStatus:409})
  await desk('call',{number})
  assert.equal(phone.callback(response),false)
  assert.equal(phone.callback(event('1',1)),true)
  assert.throws(()=>phone.confirm(fresh),{httpStatus:404})
  assert.equal(detail().readyG,980000)
  assert.equal(detail().remainingG,20000)
  phone.confirm(await invite())
  assert.equal(detail().status,'Revised quantity confirmed.')
  assert.equal(detail().remainingG,0)
  assert.equal(detail().amountCents,980000)
  assert.equal(detail().collectedCents,0)
})

test('an unanswered call needs an explicit retry and an old callback cannot select a choice for its replacement',async t=>{
  const {phone,requests,detail,act,weigh,desk,invite,event} = await setup(t)
  await desk('arm',{number})
  await act('accept')
  await weigh()
  await phone.processPlan()
  assert.equal(phone.callback(event()),true)
  assert.equal(phone.info().call.status,'unanswered')
  assert.equal(detail().status,'Waiting for buyer confirmation.')
  await assert.rejects(desk('invite'),{httpStatus:409})
  await phone.processPlan()
  assert.equal(requests.length,1)
  await desk('call',{number})
  assert.equal(requests.length,2)
  assert.equal(phone.callback(event('1')),false)
  assert.equal(phone.callback(event('3',1)),true)
  phone.confirm(await invite())
  assert.equal(detail().status,'On hold. Waiting for a new weight ticket.')
  assert.equal(detail().collectedCents,0)
  assert.equal(detail().shippedG,0)
})

test('an uncertain Vapi result consumes the plan and blocks automatic and manual retries',async t=>{
  const {phone,requests,act,weigh,desk} = await setup(t,()=>{ throw Error('Timed out') })
  await desk('arm',{number})
  await act('accept')
  await weigh()
  await assert.rejects(phone.processPlan(),{code:'VAPI_CALL_UNCERTAIN'})
  assert.equal(phone.info().call.status,'review')
  assert.equal(phone.info().armed,false)
  await phone.processPlan()
  await assert.rejects(desk('call',{number}),{httpStatus:409})
  assert.equal(requests.length,1)
})

test('an expired call plan cannot dial and a rejected request requires a manual retry',async t=>{
  let attempts=0
  const {phone,requests,act,weigh,desk} = await setup(t,()=>{
    attempts++
    return attempts===1 ? new Response(null,{status:400}) : Response.json({id:'call_2'})
  })
  await assert.rejects(desk('arm',{number:'555-0199'}),{httpStatus:400})
  await desk('arm',{number})
  t.mock.timers.tick(86401000)
  await act('accept')
  await weigh()
  await phone.processPlan()
  assert.equal(phone.info().armed,false)
  assert.equal(requests.length,0)
  await assert.rejects(desk('call',{number}),{code:'VAPI_CALL_REJECTED'})
  assert.equal(phone.info().call.status,'failed')
  await phone.processPlan()
  assert.equal(requests.length,1)
  await desk('call',{number})
  assert.equal(requests.length,2)
  assert.equal(phone.info().call.status,'pending')
})
