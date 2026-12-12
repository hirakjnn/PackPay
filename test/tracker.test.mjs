import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from '../server.mjs'
import { tracker } from '../src/tracker.mjs'

const fields = {
  product:'Cotton jersey', sku:'JER-220', lot:'LOT-9', seal:'SEAL-21',
  buyer:'Apparel', exporter:'Mills', minG:950000, maxG:1050000, rateCents:1000, invoiceG:1040000
}
const purchase = number => ({kind:'purchase', orderedG:1000000, fields:{...fields,po:number}})

async function fixture(t) {
  // Only this HTTP client may use the network. The app gets the local payment
  // simulator and an outbound transport that fails on any provider request.
  const http = globalThis.fetch
  const blocked = t.mock.method(globalThis,'fetch',()=>assert.fail('Unexpected outbound request'))
  const dir = await mkdtemp(join(tmpdir(),'packpay-tracker-'))
  const app = await start({dir,port:0,mode:'rehearsal',fetchImpl:blocked,vapi:{
    apiKey:'mock',assistantId:'mock',phoneNumberId:'mock',webhookSecret:'mock',fetchImpl:blocked
  }})
  const db = new DatabaseSync(join(dir,'rehearsal.sqlite'))
  const effects = db.prepare(`SELECT
    (SELECT count(*) FROM history) AS ledger,
    (SELECT count(*) FROM buyer_calls) AS calls,
    (SELECT count(*) FROM confirmations) AS codes,
    (SELECT count(*) FROM commands) AS payments,
    (SELECT count(*) FROM releases) AS releases`)
  const baseline = effects.get()
  t.after(async()=>{
    const afterReads = effects.get()
    db.close()
    await app.close()
    await rm(dir,{recursive:true,force:true,maxRetries:3})
    assert.equal(blocked.mock.callCount(),0)
    assert.deepEqual(afterReads,baseline,'Tracker requests must leave calls, codes and payment records untouched')
  })

  async function request(user,path,body,status=200) {
    const headers = {origin:app.url}
    if (user) {
      headers.cookie = user.cookie
      headers['x-packpay-session'] = user.sessionId
    }
    const options = {headers,redirect:'manual',signal:AbortSignal.timeout(15000)}
    if (body!==undefined) {
      headers['content-type']='application/json'
      options.method='POST'
      options.body=JSON.stringify(body)
    }
    const response = await http(app.url+path,options)
    assert.equal(response.status,status,path)
    return response
  }
  const get = async (user,path,status) => (await request(user,path,undefined,status)).json()
  async function auth(name,previous) {
    const response = await request(previous,previous?'/api/login':'/api/register',
      {name,login:name,password:'local-test-password',role:'operator',orgId:'claimed-org'})
    const user = await response.json()
    assert.equal(user.role,'member')
    assert.notEqual(user.orgId,'claimed-org')
    return {...user,cookie:response.headers.get('set-cookie').split(';')[0]}
  }
  async function create(user,order) {
    const response=await request(user,'/api/orders',order,201)
    const {id}=await response.json()
    assert.ok(id)
    return id
  }
  async function expectList(user,kind,ids,query='') {
    const result = await get(user,'/api/orders?kind='+kind+query)
    assert.equal(result.sessionId,user.sessionId)
    assert.equal(result.count,ids.length)
    assert.deepEqual(result.orders.map(o=>o.id),ids)
    assert.ok(result.orders.every(o=>o.kind===kind && !('history' in o)))
  }
  async function inaccessible(user,id) {
    for (const suffix of ['','/history','/attachments','/attachments/invoice','/count']) {
      const missing = await get(user,'/api/orders/nonexistent'+suffix,404)
      const denied = await get(user,'/api/orders/'+id+suffix,404)
      assert.deepEqual(denied,missing)
      assert.deepEqual(denied,{error:'Order unavailable.'})
    }
    // Direct links load the same empty application shell before its authenticated read.
    const direct = await request(user,'/orders/'+id)
    const missing = await request(user,'/orders/nonexistent')
    assert.equal(await direct.text(),await missing.text())
  }
  const alex = await auth('Alex')
  const colleague = await auth('Casey')
  const supplier = await auth('Supplier')
  // A trusted administrator places Casey in Alex's organization.
  const changeOrg = db.prepare('UPDATE users SET org=? WHERE user_id=?')
  changeOrg.run(alex.orgId,colleague.userId)
  assert.equal((await get(colleague,'/api/me')).orgId,alex.orgId)
  assert.notEqual(supplier.orgId,alex.orgId)
  return {alex,colleague,supplier,db,changeOrg,request,get,auth,create,expectList,inaccessible}
}

test('only the active organization and original creator can read each order',async t=>{
  const {alex,colleague,supplier,db,changeOrg,request,get,create,expectList,inaccessible}=await fixture(t)
  await get(null,'/api/orders',401)
  await get(null,'/api/orders/events',401)
  await expectList(alex,'purchase',[])
  const legacy = db.prepare('SELECT run FROM history ORDER BY seq LIMIT 1').get().run
  await inaccessible(alex,legacy)

  const po = await create(alex,{...purchase('PO-ALEX'),creator:colleague.userId,
    creatorId:colleague.userId,userId:colleague.userId,orgId:supplier.orgId})
  const sale = await create(alex,{...purchase('SO-ALEX'),kind:'sales'})
  const other = await create(colleague,purchase('PO-CASEY'))
  const outside = await create(supplier,purchase('PO-SUPPLIER'))
  const stored = db.prepare('SELECT creator,org FROM order_register WHERE run=?').get(po)
  assert.equal(stored.creator,alex.userId)
  assert.equal(stored.org,alex.orgId)
  await expectList(alex,'purchase',[po],'&userId='+colleague.userId+'&orgId='+supplier.orgId)
  await expectList(alex,'sales',[sale])
  await expectList(colleague,'purchase',[other])
  await expectList(colleague,'sales',[])
  await expectList(supplier,'purchase',[outside])
  await inaccessible(alex,other)
  await inaccessible(alex,outside)
  await inaccessible(colleague,po)
  await inaccessible(supplier,po)
  const {order} = await get(alex,'/api/orders/'+po)
  assert.equal(order.counterparty,fields.exporter)
  assert.equal((await get(alex,'/api/orders/'+sale)).order.counterparty,fields.buyer)
  assert.deepEqual((await get(alex,'/api/orders/'+po+'/history')).history,order.history)

  // Keep the same authenticated user ID but remove membership of the owning organization.
  changeOrg.run(supplier.orgId,alex.userId)
  await expectList(alex,'purchase',[])
  await expectList(alex,'sales',[])
  await inaccessible(alex,po)
  assert.equal((await request(alex,'/desk',undefined,303)).headers.get('location'),'/orders')
  for (const path of ['state','action','audit','events','verify','operations','desk-tools','capture-check']) {
    await get(alex,'/api/'+path,404)
  }
  await request(alex,'/api/desk-tools',{action:'activate',id:outside},404)
  await request(alex,'/api/action',{action:'create',...purchase('PO-DESK')},404)
})

test('linked supplier fulfillment reaches only the authorized purchase history',async t=>{
  const {alex,supplier,colleague,db,create,get,expectList,inaccessible}=await fixture(t)
  const po = await create(alex,purchase('PO-APPAREL'))
  const second = await create(alex,purchase('PO-SECOND'))
  const child = await create(supplier,{kind:'sales',orderedG:1000000,
    fields:{...fields,po:'SO-PRIVATE',buyer:'Private customer',rateCents:567}})
  const trusted = tracker({db},()=>{})
  trusted.connect(po,child)
  const startAt = Date.now()
  const event = (type,offset,extra={})=>({id:'private-'+type,revision:1,type,
    at:new Date(startAt+offset*1000).toISOString(),...extra})
  const read = async()=> (await get(alex,'/api/orders/'+po)).order
  assert.ok(trusted.record(child,event('ready',1,{quantityG:970000})))
  assert.ok(trusted.record(child,event('response',2)))
  assert.ok(trusted.record(child,event('capture',3,{amountCents:549990})))
  const ready = await read()
  assert.equal(ready.readyG,970000)
  assert.equal(ready.remainingG,30000)
  assert.equal(ready.balanceLabel,'Awaiting a decision')
  assert.equal(ready.collectedCents,0)
  assert.equal(ready.shippedG,0)
  assert.equal(ready.amountCents,1000000)
  assert.deepEqual(ready.history.map(e=>e.text),['Order created.','Quantity ready. 970 kg'])
  assert.equal((await get(supplier,'/api/orders/'+child)).order.collectedCents,549990)

  const reply = event('response',4)
  const capture = event('capture',6,{amountCents:970000})
  assert.ok(trusted.record(po,reply))
  assert.ok(trusted.record(po,event('partial',5,{quantityG:970000})))
  assert.ok(trusted.record(po,capture))
  assert.equal(trusted.record(po,reply),false)
  assert.equal(trusted.record(po,capture),false)
  assert.equal(trusted.record(po,event('final',7,{revision:0,quantityG:900000,amountCents:900000})),false)
  const paid = await read()
  assert.equal(paid.balanceLabel,'Due later')
  assert.equal(paid.collectedCents,970000)
  assert.equal(paid.shippedG,0)
  for (const label of ['Response received.','Payment verified.']) {
    assert.equal(paid.history.filter(e=>e.text.startsWith(label)).length,1)
  }
  const pickup = event('pickup',8,{quantityG:970000})
  assert.ok(trusted.record(child,pickup))
  assert.equal(trusted.record(child,pickup),false)
  assert.equal((await read()).shippedG,970000)
  const delivered = event('delivery',9,{quantityG:970000})
  assert.ok(trusted.record(child,delivered))
  const complete = await read()
  assert.equal(complete.shippedG,970000)
  assert.equal(complete.remainingG,30000)
  assert.equal(complete.updatedAt,delivered.at)
  assert.deepEqual(complete.history.at(-1),{at:delivered.at,text:'Delivery confirmed. 970 kg'})
  assert.doesNotMatch(JSON.stringify(complete),/SO-PRIVATE|Private customer|private-|549990/)
  assert.ok(!JSON.stringify(complete).includes(child))
  await expectList(alex,'purchase',[po,second])
  await expectList(alex,'sales',[])
  await expectList(supplier,'sales',[child])
  await inaccessible(alex,child)
  await inaccessible(colleague,po)
  await inaccessible(supplier,po)
})

test('account changes revoke the old stream and cookie without notifying other users',async t=>{
  const {alex,colleague,supplier,request,get,create,auth,expectList,inaccessible}=await fixture(t)
  async function subscribe(user) {
    const response = await request(user,'/api/orders/events')
    assert.match(response.headers.get('content-type'),/^text\/event-stream/)
    return response
  }
  const a = await subscribe(alex), c = await subscribe(colleague), s = await subscribe(supplier)
  const po = await create(alex,purchase('PO-ALEX'))
  const other = await create(colleague,purchase('PO-CASEY'))
  await create(colleague,{...purchase('SO-CASEY'),kind:'sales'})
  const switched = await auth('Casey',alex)
  assert.notEqual(switched.sessionId,alex.sessionId)
  assert.equal(switched.userId,colleague.userId)
  await get(alex,'/api/orders',401)
  await get(alex,'/api/orders/events',401)
  await request({...switched,sessionId:alex.sessionId},'/api/orders',purchase('PO-STALE'),401)
  await expectList(switched,'purchase',[other])
  await inaccessible(switched,po)
  for (const user of [colleague,supplier,switched]) await request(user,'/api/logout',{})
  await get(switched,'/api/me',401)
  // Read through EOF after revocation. No sleeps or guessed network timing.
  const messages = async response => (await response.text()).split('\n').filter(line=>line && !line.startsWith(':'))
  assert.deepEqual(await messages(a),['data: changed','data: signed-out'])
  assert.deepEqual(await messages(c),['data: changed','data: changed','data: signed-out'])
  assert.deepEqual(await messages(s),['data: signed-out'])
})
