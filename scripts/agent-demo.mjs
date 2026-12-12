import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { start } from '../server.mjs'
import { deskCookie } from './access.mjs'
import { line, reporter } from './agent.mjs'

const check = ok => { if (!ok) throw Error() }
const mode = 'rehearsal'
const report = reporter()
const stop = new AbortController()
const pause = () => wait(process.argv.includes('--fast')?0:700,undefined,{signal:stop.signal})
process.once('SIGINT',()=>stop.abort())

// A local stub receives the worker's request. It never forwards it to Vapi.
const calls=[]
const vapi={
  apiKey:'offline', assistantId:'offline', phoneNumberId:'offline', webhookSecret:'offline',
  fetchImpl:async (_,init) => {
    const {assistantId,phoneNumberId,assistantOverrides}=JSON.parse(init.body)
    const id='local_'+(calls.length+1)
    calls.push({id,assistantId,phoneNumberId,assistantOverrides})
    return Response.json({id})
  }
}

let dir, app, stage='startup'
try {
  console.log('PackPay  |  Offline agent demo  |  Temporary local database')
  console.log('Vapi and Stripe are simulated. No external calls or payments.\n')
  dir=await mkdtemp(join(tmpdir(),'packpay-agent-'))
  app=await start({dir, mode, port:0, vapi})
  const origin=app.url
  check(new URL(origin).hostname==='127.0.0.1')
  const cookie=await deskCookie(origin,dir,mode)
  async function request(path,body,headers={cookie},expected=200) {
    stop.signal.throwIfAborted()
    const res=await fetch(origin+path,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body)
    })
    check(res.status===expected)
    return res.json()
  }
  async function status() {
    const [state,desk]=await Promise.all([request('/api/state'),request('/api/desk-tools')])
    check(state.mode===mode && !state.stripeConfigured && !state.metronomeConfigured)
    report(state,desk)
    return {state,desk}
  }
  async function until(test) {
    const deadline=Date.now()+10000
    do {
      const view=await status()
      if (test(view)) return view
      await wait(125)
    } while (Date.now()<deadline)
    throw Error()
  }
  const act=async (action,fields={}) => {
    const {version}=await request('/api/state')
    await request('/api/action',{action,version,...fields})
    return status()
  }

  stage='order creation'
  const fields={
    po:'PO-DEMO',sku:'JERSEY',lot:'LOT-A',seal:'SEAL-A',product:'Cotton jersey',
    buyer:'Harbor Apparel',exporter:'Tiruppur Mills',minG:950000,maxG:1050000,invoiceG:1040000,rateCents:1000
  }
  const {desk:{current:{id,revision}}}=await act('create',{kind:'purchase',orderedG:1000000,fields})
  await pause()
  stage='automatic call setup'
  await request('/api/desk-tools',{action:'arm',id,revision,consent:true,number:'+12025550199'})
  check((await status()).desk.armed)
  await pause()
  stage='authorization'
  check((await act('accept')).state.payment.status==='requires_capture')
  await pause()

  stage='signed weighing'
  const {state}=await act('ticket',{grossG:1040000,tareG:70000})
  check(state.order.ticket.verified && state.order.ticket.netG===970000 && state.decision.correctionCents===70000)
  stage='automatic call'
  const waiting=await until(({desk})=>desk.call?.status==='pending')
  check(!waiting.desk.armed && calls.length===1)
  await pause()

  stage='buyer selection'
  const message={type:'tool-calls',call:calls[0],timestamp:Date.now(),
    toolCallList:[{type:'function',id:'choice',function:{name:'record_resolution',arguments:{choice:'2'}}}]}
  const respond=()=>request('/webhooks/vapi',{message},{authorization:'Bearer '+vapi.webhookSecret})
  await respond()
  await respond()
  const response=await status()
  check(response.desk.call.status==='response' && !response.state.order.approval && !response.state.instruction)
  await pause()

  stage='separate buyer confirmation'
  const invite=await request('/api/desk-tools',{action:'invite',id,revision:waiting.desk.current.revision})
  const token=new URL(invite.url).hash.slice(1)
  const summary=await request('/api/confirm',{token},{})
  check(summary.resolution==='partial' && summary.readyG===970000)
  const approval={token,code:invite.code}
  check((await request('/api/confirm',approval,{})).ok)
  await request('/api/confirm',approval,{},404)
  check((await status()).desk.call.status==='confirmed')
  const order=async ()=>(await request('/api/orders/'+encodeURIComponent(id))).order
  const partial=await order()
  check(partial.remainingG===30000 && partial.balanceLabel==='Due later' && partial.shippedG===0)
  check(partial.history.filter(e=>e.text.startsWith('Response received.')).length===1)
  line('TRACKER','970 kg ready, 30 kg due later, 0 kg shipped.')
  line('REPLAY','Duplicate response ignored. Reused confirmation rejected.')
  await pause()

  stage='invoice revision'
  await act('revise')
  await pause()
  stage='vendor approval'
  await act('approve')
  await pause()
  stage='partial capture'
  const pending=await act('capture')
  check(!pending.state.release && pending.state.instruction.amountCents===970000)
  stage='payment event'
  await until(({state})=>state.release?.amountCents===970000)
  await pause()
  stage='independent payment verification'
  const verification=await request('/api/verify')
  check(verification.status==='verified' && verification.checks.every(c=>c.ok))
  line('VERIFY','Checkout, payment, charge, weight and clearance agree.')
  await act('replay')
  const paid=await order()
  check(paid.collectedCents===970000 && paid.shippedG===0 && paid.history.filter(e=>e.text.startsWith('Payment verified.')).length===1)
  line('REPLAY','Repeated payment event ignored. One collection recorded.')
  await pause()
  stage='carrier pickup'
  await act('pickup')
  check((await order()).shippedG===970000 && calls.length===1 && (await request('/api/audit')).chainIntact)
  line('COMPLETE','One simulated call, one collection, 970 kg shipped. Audit trail intact.')
} catch {
  if (stop.signal.aborted) line('STOPPED','Demo stopped.')
  else {
    line('STOPPED','The demo could not complete '+stage+'.')
    process.exitCode=1
  }
} finally {
  await app?.close()
  if (dir) await rm(dir,{recursive:true,force:true,maxRetries:3})
}
