import test from 'node:test'
import assert from 'node:assert/strict'
import {project} from '../src/project.mjs'

const at=i=>new Date(Date.UTC(2026,2,2,12,i)).toISOString()
const fixture=()=>({
  trackerRevision:3,
  order:{id:'run',kind:'purchase',po:'P-8',buyer:'My firm',exporter:'Supplier',orderedG:1000000,
    terms:{revision:1,rateCents:1000,capCents:1050000},invoice:{totalCents:1040000,revision:'A'}},
  payment:{status:'none',amountCapturable:0,amountReceived:0}
})
const event=(type,index,fields={})=>({type,id:'entry-'+index,at:at(index),revision:3,...fields})
const row=(snapshot,index)=>({snapshot:structuredClone(snapshot),at:at(index),seq:index,detail:'phone, secret and provider data'})

test('only reports saved outcomes for this revision, with no raw callback or audit content',()=>{
  const s=fixture(), ledger=[row(s,0)]
  const pending=event('pending',1)
  const answer=event('response',2,{code:'987654',recordingUrl:'sensitive'})
  const decision=event('final',3,{quantityG:970000,amountCents:970000})
  assert.equal(project(s,ledger,[pending]).status,'Waiting for buyer confirmation.')
  assert.equal(project(s,ledger,[answer,pending]).status,'Response received. Confirmation pending.')
  const r=project(s,ledger,[pending,answer,decision,answer,event('pending',4),event('reweigh',5,{revision:2}),event('completed',6)])
  assert.equal(r.counterparty,'Supplier')
  assert.equal(r.number,'P-8')
  assert.equal(r.status,'Revised quantity confirmed.')
  assert.equal(r.updatedAt,decision.at)
  assert.equal(r.amountCents,970000)
  assert.equal(r.history.length,4)
  assert.match(r.history.at(-1).text,/970 kg.*9,700.*USD/)
  assert.doesNotMatch(JSON.stringify(r),/987654|secret|phone|sensitive|provider|entry-/)
  assert.equal(r.collectedCents,0)
  assert.equal(r.shippedG,0)
})

test('linked readiness, partial decisions, collection and carrier activity stay independent',()=>{
  const s=fixture(),ledger=[row(s,0)]
  const events=[event('ready',1,{quantityG:970000})]
  let r=project(s,ledger,events)
  assert.equal(r.orderedG,1000000)
  assert.equal(r.readyG,970000)
  assert.equal(r.remainingG,30000)
  assert.equal(r.balanceLabel,'Awaiting a decision')
  events.push(event('partial',2,{quantityG:970000}))
  r=project(s,ledger,events)
  assert.equal(r.status,'Partial shipment approved.')
  assert.equal(r.balanceLabel,'Due later')
  assert.equal(r.remainingG,30000)
  assert.equal(r.shippedG,0)
  events.push(event('vendor',3))
  assert.equal(project(s,ledger,events).status,'Vendor approved. Payment verification pending.')
  const payment=event('capture',4,{amountCents:970000})
  events.push(payment,payment)
  r=project(s,ledger,events)
  assert.equal(r.collectedCents,970000)
  assert.equal(r.shippedG,0)
  assert.equal(r.history.filter(h=>h.text.startsWith('Payment verified.')).length,1)
  const pickup=event('pickup',5,{quantityG:970000})
  events.push(pickup,pickup,event('delivery',6,{quantityG:970000}))
  r=project(s,ledger,events)
  assert.equal(r.shippedG,970000)
  assert.equal(r.remainingG,30000)
  assert.equal(r.balanceLabel,'Due later')
  assert.deepEqual(r.history.slice(-2),[
    {at:at(5),text:'Pickup confirmed. 970 kg'},
    {at:at(6),text:'Delivery confirmed. 970 kg'}
  ])
})

test('saved authorization persists after capture, with no collection until actual release',()=>{
  const s=fixture(),ledger=[row(s,0)]
  s.payment={id:'pi_private',status:'requires_capture',amountCapturable:1050000}
  ledger.push(row(s,1))
  s.order.ticket={hash:'private',verified:true,netG:970000}
  ledger.push(row(s,2))
  s.order.approval={approvedAt:at(3),decisionHash:'private',amountCents:970000}
  ledger.push(row(s,3))
  s.payment={id:'pi_private',status:'pending',amountCapturable:0,amountReceived:970000}
  ledger.push(row(s,4))
  let r=project(s,ledger)
  assert.equal(r.authorizedCents,1050000)
  assert.equal(r.collectedCents,0)
  assert.equal(r.status,'Vendor approved. Payment verification pending.')
  s.release={at:at(5),amountCents:970000}
  s.payment.status='succeeded'
  ledger.push(row(s,5),row(s,6))
  r=project(s,ledger)
  assert.equal(r.authorizedCents,1050000)
  assert.equal(r.collectedCents,970000)
  assert.equal(r.shippedG,0)
  assert.equal(r.updatedAt,at(5))
  s.pickedUpAt=at(7)
  ledger.push(row(s,7),row(s,8))
  r=project(s,ledger)
  assert.equal(r.shippedG,970000)
  assert.doesNotMatch(JSON.stringify(r),/private/)
})

test('sales orders use the customer, omit unavailable quantities and reject unverified tickets',()=>{
  const s=fixture()
  s.order.kind='sales'
  delete s.order.orderedG
  delete s.trackerRevision
  s.order.ticket={netG:970000,verified:false}
  const r=project(s,[row(s,0)],[event('reweigh',1,{revision:1})])
  assert.equal(r.status,'On hold. Waiting for a new weight ticket.')
  assert.equal(r.counterparty,s.order.buyer)
  assert.equal(r.orderedG,null)
  assert.equal(r.remainingG,null)
  assert.equal(r.readyG,null)
})
