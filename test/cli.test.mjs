import test from 'node:test'
import assert from 'node:assert/strict'
import {cliTransport} from '../src/cli.mjs'
import {API_VERSION, createStripe} from '../src/stripe.mjs'

test('CLI transport scopes calls to the PackPay profile without a CLI key on the command line', async()=>{
  const calls=[]
  const cli=cliTransport(async(_,args,opts)=>{
    calls.push(args)
    assert.equal(opts.env.STRIPE_API_KEY,undefined)
    return {stdout:JSON.stringify(args[1]==='/v1/account'?{object:'account',id:'acct_ex'}:
    {object:'payment_intent',id:'pi_123',livemode:false})}
  })
  const api=createStripe({cli,account:'acct_ex'})
  await api.accountId()
  await api.intent('pi_123')
  await api.capture('pi_123',112500,'decision_hash')
  assert.ok(calls.every(args=>args.includes('packpay') && args.includes(API_VERSION) && !args.includes('--live')))
  assert.ok(calls[1].includes('expand[]=latest_charge'))
  assert.ok(calls[2].includes('amount_to_capture=112500'))
  assert.ok(calls[2].includes('decision_hash'))
  await assert.rejects(cli('https://api.stripe.com/v1/refunds',{method:'POST'}))
  await assert.rejects(cli('https://untrusted.example/v1/account',{method:'GET'}))
})
