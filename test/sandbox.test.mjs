import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { supervise } from '../scripts/sandbox.mjs'

function setup(t) {
  const calls = []
  const logs = []
  const exitCode = process.exitCode
  const stop = supervise({
    port:4242, key:'private-server-test', account:'acct_example', env:{},
    log:line=>logs.push(line),
    run(cmd,args,options) {
      const child = Object.assign(new EventEmitter(), {
        cmd,args,options,stdout:new PassThrough(),stderr:new PassThrough(),
        kill() { this.killed=true; this.stdout.end(); this.stderr.end() }
      })
      calls.push(child)
      return child
    }
  })
  t.after(()=>{ stop(0); process.exitCode = exitCode })
  return {calls,logs}
}

test('launcher waits for the CLI signing secret, keeps it private and stops with the server', t=>{
  const {calls,logs} = setup(t)
  const listener = calls[0]
  assert.ok(listener.args.includes('http://127.0.0.1:4242/webhook'))
  assert.ok(!listener.args.includes('--live'))
  listener.stderr.write('Connecting...\nReady! Your webhook signing secret is wh')
  assert.equal(calls.length,1)
  listener.stderr.write('sec_thisisafakesecret\n')
  listener.stdout.write('Another line whsec_anotherfakevalue\n')
  assert.equal(calls.length,2)
  const server = calls[1]
  assert.equal(server.options.env.STRIPE_WEBHOOK_SECRET,'whsec_thisisafakesecret')
  assert.equal(server.options.env.STRIPE_ACCOUNT_ID,'acct_example')
  assert.equal(server.options.env.PACKPAY_MODE,'sandbox')
  assert.equal(server.options.env.STRIPE_SECRET_KEY,'private-server-test')
  assert.doesNotMatch(JSON.stringify([logs,listener.args,server.args]),/whsec|private-server-test/)
  server.emit('exit',0)
  assert.ok(listener.killed)
})

test('failed listener leaves the server offline',t=>{
  const {calls} = setup(t)
  calls[0].emit('exit',1)
  assert.equal(calls.length,1)
  assert.equal(process.exitCode,1)
})
