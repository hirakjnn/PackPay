import { portal } from './src/portal.mjs'
import http from 'node:http'
import { existsSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'
import { once } from 'node:events'
import { operations } from './src/operations.mjs'
import { workflow } from './src/workflow.mjs'
import { cliTransport } from './src/cli.mjs'
import { createStripe,validateIntent } from './src/stripe.mjs'

export function config() {
  const dir=process.env.PACKPAY_HOME || join(process.env.LOCALAPPDATA || join(homedir(),'.local','share'),'PackPay')
  const file=join(dir,'sandbox.env')
  const e={...(existsSync(file)?parseEnv(readFileSync(file,'utf8')):{}),...process.env}
  const port=Number(e.PORT || 4242)
  const mode=e.PACKPAY_MODE || (e.STRIPE_SECRET_KEY?'sandbox':'rehearsal')
  return {dir,mode,port,cli:e.PACKPAY_TRANSPORT==='cli'?cliTransport():null,key:e.STRIPE_SECRET_KEY,webhookSecret:e.STRIPE_WEBHOOK_SECRET,
    appUrl:e.APP_URL || 'http://localhost:'+port,account:e.STRIPE_ACCOUNT_ID || undefined,
    vapi:{apiKey:e.VAPI_API_KEY,assistantId:e.VAPI_ASSISTANT_ID,phoneNumberId:e.VAPI_PHONE_NUMBER_ID,
      webhookSecret:e.VAPI_WEBHOOK_SECRET},
    meterToken:e.METRONOME_SANDBOX_TOKEN,customerId:e.METRONOME_CUSTOMER_ID}
}

const mime = {'/operations.js':'text/javascript','/operations.css':'text/css','/':'text/html','/app.js':'text/javascript','/style.css':'text/css','/mark.svg':'image/svg+xml'}
async function bytes(req,max) {
  const chunks=[]
  let n=0
  for await (const chunk of req) {
    if ((n+=chunk.length)>max) throw Error('Request too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function start(options=config()) {
  const {dir,mode,port=4242}=options
  if (!['rehearsal','sandbox'].includes(mode)) throw Error('Unknown payment mode')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const stripe=mode==='sandbox'?createStripe(options):null
  if (stripe && !/^whsec_\S+$/.test(options.webhookSecret)) throw Error('Missing webhook signing secret')
  let access
  const getState=()=>app.state()
  // This opt-in test record can be checked independently but cannot affect a shipment.
  function captureCheck() {
    if (!stripe) return null
    const file=join(dir,'capture-check-'+app.db.current.merchant+'.json')
    if (!existsSync(file)) return null
    const check=JSON.parse(readFileSync(file,'utf8'))
    return check.result?.standaloneTest===true ? check : null
  }
  const app=await workflow({...options,stripe,onchange:(v,s)=>access?.changed(v,s)})
  access=portal({app,options,bytes,enqueue})
  // All mutations and background jobs serialize. SQLite enforces uniqueness across restarts.
  let tail=Promise.resolve()
  function enqueue(fn) {
    const run=tail.then(fn)
    tail=run.catch(()=>{})
    return run
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'")
    res.setHeader('Referrer-Policy','no-referrer')
    const send=(status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
    const deny=(status=403)=>send(status,{error:'Request unavailable',code:'DENIED'})
    const path=req.url.split('?')[0]
    const host=req.headers.host
    const hosts=['localhost','127.0.0.1'].map(h=>h+':'+server.address().port)
    try {
      if(req.method==='POST' && path==='/webhooks/vapi') return await access.webhook(req,res,send)
      if (req.method==='POST' && path==='/webhook') {
        if (!stripe) return deny(400)
        let event
        try { event=stripe.event(await bytes(req,1024*1024),req.headers['stripe-signature']) }
        catch { return deny(400) }
        await enqueue(()=>app.receive(event))
        return send(200,{received:true})
      }
      if (!hosts.includes(host) || req.headers['sec-fetch-site']==='cross-site' &&
        (req.method!=='GET'||path.startsWith('/api/'))) return deny()
      function serve(name) {
        const body=readFileSync(new URL('public/'+name,import.meta.url))
        const type={'html':'text/html','css':'text/css','js':'text/javascript','svg':'image/svg+xml'}[name.split('.').pop()]
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
        res.end(body)
      }
      if(await access.handle(req,res,path,send,deny,serve)!==false) return
      if (req.method==='GET') {
        if (Object.hasOwn(mime,path)) return serve(path.slice(1))
        if (path==='/api/operations') return send(200,{...operations(app.db,mode),hasCaptureCheck:!!captureCheck()})
        if (path==='/api/capture-check') {
          const check=captureCheck()
          if (!check) return deny(404)
          const {order:o,paymentId,command}=check
          const pi=await stripe.intent(paymentId)
          validateIntent(pi,{...o,paymentId,capCents:o.terms.capCents})
          if (pi.status!=='succeeded' || pi.amount_received!==command.amountCents ||
              o.approval?.decisionHash!==command.decisionHash || pi.amount!==command.held)
            return send(409,{error:'Sandbox charge does not match the test instruction.'})
          return send(200,{paymentId,charge:pi.latest_charge.id,method:pi.capture_method,
            held:pi.amount,captured:pi.amount_received,remaining:pi.amount_capturable,
            status:pi.status,at:new Date().toISOString()})
        }
        if (path==='/api/state') return send(200,getState())
        if (path==='/api/verify') return send(200,{...await app.check(),mode})
        if (path==='/api/audit') {
          res.setHeader('Content-Disposition','attachment; filename="'+app.db.current.order.po+'-audit.json"')
          const {checkoutUrl,...record}=app.state()
          return send(200,{...record,chainIntact:app.db.intact()})
        }
      }
      return deny(404)
    } catch(err) {
      if(err.httpStatus) return send(err.httpStatus,{error:err.message})
      if(err.client && err.status) return send(err.status,{error:err.code.replaceAll('_',' '),code:err.code})
      if (err.client || err.code && err.message===err.code)
        return send(409,{code:err.code,error:err.message.replaceAll('_',' ')})
      const provider=/^Stripe |^Hosted |^Missing buyer|^Missing recipient/.test(err.message)
      return send(provider?502:500,{code:'CHECK_FAILED',error:provider?err.message:'Unable to complete this check. Review the order before retrying.'})
    }
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  let running=false, retry=0
  const timer=setInterval(()=>{
    if (!running && Date.now()>=retry) {
      running=true
      enqueue(async()=>{await app.tick();await access.tick()}).catch(()=>{retry=Date.now()+5000;console.warn('Worker paused. Check payment and storage access.')}).finally(()=>{running=false})
    }
  },300)
  return {url:'http://127.0.0.1:'+server.address().port,async close(){
    clearInterval(timer)
    access.close()
    await new Promise(resolve=>server.close(resolve))
    await tail
    app.db.close()
  }}
}

if (import.meta.main) {
  const options=config()
  try {
    const app=await start(options)
    console.log('PackPay · '+options.mode+' · '+app.url)
    process.once('SIGINT',()=>app.close())
    process.once('SIGTERM',()=>app.close())
  } catch (err) {
    console.error(err.code==='EADDRINUSE'?'Port in use. Close the existing PackPay window first.':err.message)
    process.exitCode=1
  }
}
