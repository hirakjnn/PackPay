// Explicit sandbox integration check only. No app route invokes this script.
// The separate test PaymentIntent cannot release an order or send billable usage.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'
import {writeFileSync,readFileSync,existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {config} from '../server.mjs'
import {executable,profile,cliEnv,cliTransport} from '../src/cli.mjs'
import {createStripe,API_VERSION,validateIntent} from '../src/stripe.mjs'
import {newOrder,submitTicket,reviseInvoice,approve,requireCapture,warehouseKeys} from '../src/policy.mjs'

const run=promisify(execFile)
async function stripeJson(args) {
  const {stdout}=await run(executable,[...args,...profile],{env:cliEnv(),windowsHide:true,timeout:20000})
  return JSON.parse(stdout)
}
async function check() {
  const merchant=process.env.STRIPE_ACCOUNT_ID
  if (!merchant || process.argv[2]!=='--test-visa') throw Error('Set STRIPE_ACCOUNT_ID and specify --test-visa to run the separate sandbox test.')
  const who=await stripeJson(['whoami','--format','json'])
  if (!who.authorized || who.mode!=='test' || who.account_id!==merchant) throw Error('Use the approved sandbox CLI profile.')
  const api=createStripe({cli:cliTransport(),account:merchant})
  await api.accountId()
  const {dir}=config()
  const keys=warehouseKeys(dir)
  const file=join(dir,'capture-check-'+merchant+'.json')
  const state=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{order:newOrder('test_'+randomUUID()),at:Date.now()}
  const save=()=>writeFileSync(file,JSON.stringify(state),{mode:0o600})
  const o=state.order
  const ref={id:o.id,po:o.po,sku:o.sku,lot:o.lot,seal:o.seal,capCents:o.terms.capCents}
  if(!state.paymentId){
    if(Date.now()-state.at>3600000)throw Error('Old attempt. Review the sandbox before retrying.')
    save()
    const fields={amount:ref.capCents,currency:'usd',payment_method:'pm_card_visa',
      capture_method:'manual',confirm:true,description:'PackPay standalone sandbox test only',
      'automatic_payment_methods[enabled]':true,'automatic_payment_methods[allow_redirects]':'never',
      'metadata[orderId]':o.id,'metadata[po]':o.po,'metadata[sku]':o.sku,'metadata[lot]':o.lot,'metadata[seal]':o.seal}
    const created=await stripeJson(['post','/v1/payment_intents','--confirm','-v',API_VERSION,'-i',o.id,
      ...Object.entries(fields).flatMap(([k,v])=>['-d',k+'='+v])])
    if (created.livemode!==false || !created.id) throw Error('Sandbox intent creation failed.')
    state.paymentId=created.id
    save()
  }
  ref.paymentId=state.paymentId
  const pi=await api.intent(state.paymentId)
  const before=validateIntent(pi,ref)
  if(pi.status==='requires_capture'){
    const payment={id:pi.id,status:pi.status,currency:pi.currency,amountCapturable:pi.amount_capturable,captureBefore:before}
    if (!o.ticket) {
      submitTicket(o,{ticket:'WH-902'},keys)
      reviseInvoice(o)
      approve(o,payment)
    }
    const decision=requireCapture(o,payment)
    assert.equal(decision.amountCents,970000)
    // The first sandbox probe used a rejected multicapture-only flag.
    // A corrected request has a new, stable key and still requires a fresh full hold.
    const requestKey=decision.captureKey+'-single'
    state.command={...decision,requestKey,held:pi.amount_capturable,deadline:before}
    save()
    await api.capture(pi.id,decision.amountCents,requestKey)
  }
  const result=await api.intent(state.paymentId)
  validateIntent(result,ref)
  assert.equal(result.status,'succeeded')
  assert.equal(result.amount_received,state.command.amountCents)
  assert.equal(result.amount_capturable,0)
  state.result={standaloneTest:true,mode:'sandbox',idEnding:result.id.slice(-8),
    heldCents:state.command.held,capturedCents:result.amount_received,remainingCapturableCents:result.amount_capturable,
    status:result.status,checkedAt:new Date().toISOString()}
  save()
  console.log(JSON.stringify(state.result))
}
check().catch(e=>{
  console.error(e.stdout || e.stderr ? 'Stripe CLI operation failed. Check the sandbox in Dashboard.' : e.message)
  process.exitCode=1
})
