import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { executable as stripe, profile, cliEnv } from '../src/cli.mjs'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const events = [
  'checkout.session.completed', 'checkout.session.expired',
  'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
  'payment_intent.amount_capturable_updated', 'payment_intent.succeeded',
  'payment_intent.canceled', 'payment_intent.payment_failed',
  'charge.refunded', 'charge.dispute.created'
].join(',')

function cliAccount(env) {
  const result = spawnSync(stripe,['get','/v1/account',...profile],{
    env, encoding:'utf8', timeout:20000, windowsHide:true, stdio:['ignore','pipe','pipe']
  })
  if (result.error?.code==='ENOENT') throw Error('Install the Stripe CLI executable on PATH and run stripe login. See SETUP.md.')
  let account
  try { account = JSON.parse(result.stdout) } catch {}
  if (result.status!==0 || account?.object!=='account' || !/^acct_[a-zA-Z0-9]+$/.test(account.id))
    throw Error('Could not read the Stripe CLI test account. Check connectivity and run stripe login.')
  return account.id
}

export function supervise({port,key,account,env,run=spawn,log=console.error}) {
  let server
  let stopped = false
  const listener = run(stripe,['listen',...profile,'--events',events,'--forward-to','http://127.0.0.1:'+port+'/webhook'],
    {env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  const deadline = setTimeout(()=>stop(1,'Stripe listener timed out. Check the CLI login and network.'),45000)
  function stop(code, message) {
    if (stopped) return
    stopped = true
    clearTimeout(deadline)
    process.exitCode = code
    if (message) log(message)
    server?.kill()
    listener.kill()
  }
  listener.on('error',()=>stop(1,'Could not start the Stripe CLI.'))
  listener.on('exit',()=>stop(1,'Stripe listener stopped. Check your CLI login and restart Sandbox.cmd.'))
  // Never relay CLI output. Read the signing secret from the actual forwarding session.
  for (const pipe of [listener.stdout,listener.stderr]) {
    const lines = createInterface({input:pipe,crlfDelay:Infinity})
    lines.on('line',line=>{
      if (stopped || server) return
      const secret = stripVTControlCharacters(line).match(/\bwhsec_[a-zA-Z0-9_-]{12,}/)?.[0]
      if (!secret) return
      clearTimeout(deadline)
      log('Stripe test listener ready. Starting PackPay.')
      server = run(process.execPath,['server.mjs'],{
        cwd:root,windowsHide:true,stdio:'inherit',
        env:{...process.env,STRIPE_SECRET_KEY:key || '',STRIPE_WEBHOOK_SECRET:secret,
          PACKPAY_TRANSPORT:key?'https':'cli',
          STRIPE_ACCOUNT_ID:account,PACKPAY_MODE:'sandbox',PORT:String(port)}
      })
      server.on('error',()=>stop(1,'Could not start the PackPay server.'))
      server.on('exit',code=>stop(code ?? 1))
    })
  }
  return stop
}

async function main() {
  const data = process.env.PACKPAY_HOME || join(process.env.LOCALAPPDATA || homedir(),'PackPay')
  const config = join(data,'sandbox.env')
  if (existsSync(config)) process.loadEnvFile(config)
  // Keep the offline rehearsal open on 4242 while testing Stripe.
  const port = Number(process.env.PORT || 4243)
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('Invalid PORT.')
  const env = cliEnv()
  const check=spawnSync(stripe,['whoami','--format','json',...profile],{
    env,encoding:'utf8',windowsHide:true,timeout:20000,stdio:['ignore','pipe','pipe']
  })
  if(check.error?.code==='ENOENT') throw Error('Install Stripe CLI first. See SETUP.md.')
  let authenticated=false
  try {
    const who=JSON.parse(check.stdout)
    authenticated=who.authorized===true && who.mode==='test'
  } catch {}
  if (!authenticated) {
    console.error('Sign in to your sandbox on the Stripe page.')
    const login=spawnSync(stripe,['login',...profile],{env,stdio:'inherit'})
    if (login.status!==0) throw Error('Stripe sign-in was not completed.')
  }
  const account = cliAccount(env)
  if (process.env.STRIPE_ACCOUNT_ID && process.env.STRIPE_ACCOUNT_ID !== account)
    throw Error('CLI and configured test accounts differ. Sign in to the same sandbox.')
  const key = process.env.STRIPE_SECRET_KEY
  if (key && !/^[rs]k_test_[a-zA-Z0-9_-]+$/.test(key)) throw Error('PackPay requires a Stripe test server key.')
  console.error('Starting the test webhook listener for account ending '+account.slice(-4)+'...')
  console.error('When the listener and server are ready, open http://localhost:'+port)
  const stop = supervise({port,key,account,env})
  process.once('SIGINT',()=>stop(0))
  process.once('SIGTERM',()=>stop(0))
  process.once('exit',()=>stop(process.exitCode || 0))
}

if (import.meta.main) main().catch(error=>{
  console.error(error.message)
  process.exitCode = 1
})
