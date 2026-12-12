import {identity,check} from './identity.mjs'
import {tracker} from './tracker.mjs'
import {createVapi} from './vapi.mjs'
import {calls} from './calls.mjs'

const assets=['orders.css','orders.js','login.css','login.js','confirm.js','new.css','new.js','desktools.css','desktools.js']
export function portal({app,options,bytes,enqueue}) {
  const {dir,mode}=options
  const streams=new Map()
  function revoke(digest) {
    for(const [res,client] of streams) if(client.digest===digest) {
      streams.delete(res)
      res.end('data: signed-out\n\n')
    }
  }
  const auth=identity(app.db.db,mode,revoke)
  function live(client) {
    const active=auth.lookup(client.digest)
    return active && active.orgId===client.user.orgId && active.userId===client.user.userId && active.role===client.user.role
  }
  const track=tracker(app.db,(org,userId)=>{
    for(const [res,client] of streams) {
      if(client.channel!=='orders' || org!==client.user.orgId || userId!==client.user.userId) continue
      if(!live(client)) revoke(client.digest)
      else res.write('data: changed\n\n')
    }
  })
  const vapi=createVapi(mode==='sandbox' || options.vapi?.fetchImpl ? options.vapi : {})
  function deskUpdate() {
    for(const [res,client] of streams) if(client.channel==='desk'&&live(client)) res.write('event: desk-update\ndata: changed\n\n')
  }
  const call=calls(app.db,track,vapi,dir,deskUpdate)
  function changed(version,state) {
    for(const [res,client] of streams) if(client.channel==='desk') {
      if(!live(client)) revoke(client.digest)
      else res.write('data: '+version+'\n\n')
    }
    call.cleanup()
    track.changed(state.order.id)
    deskUpdate()
  }
  const pulse=setInterval(()=>{
    call.cleanup()
    for(const [res,c] of streams) {
      if(live(c)) res.write(': heartbeat\n\n')
      else revoke(c.digest)
    }
  },15000)
  function close() {
    clearInterval(pulse)
    for(const res of streams.keys()) res.end()
    streams.clear()
  }
  async function webhook(req,res,send) {
    const e=vapi.event(await bytes(req,1024*1024),req.headers)
    const saved=e?.callId ? await enqueue(()=>call.callback(e)) : false
    send(200,vapi.reply(e,saved))
  }
  async function handle(req,res,path,send,deny,serve) {
    const {user,digest}=auth.from(req)
    const operator=user?.role==='operator'
    const get=req.method==='GET'
    const url=new URL(req.url,'http://localhost')
    function redirect(location) {
      res.writeHead(303,{Location:location})
      res.end()
    }
    function stream(channel) {
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'})
      streams.set(res,{digest,user,channel})
      res.on('close',()=>streams.delete(res))
      res.write(channel==='desk'?'data: '+app.db.version+'\n\n':': connected\n\n')
    }
    async function input() {
      check(req.method==='POST'&&req.headers.origin==='http://'+req.headers.host&&
        /^application\/json(?:;|$)/i.test(req.headers['content-type']),'Request unavailable.',403)
      let body
      try {body=JSON.parse(await bytes(req,8192))} catch {}
      check(body && typeof body==='object'&&!Array.isArray(body),'Invalid request.')
      return body
    }
    if(get && path==='/') return redirect(user?(operator?'/desk'+url.search:'/orders'):'/login')
    if(get && ['/login','/confirm'].includes(path)) return serve(path.slice(1)+'.html')
    if(get && assets.includes(path.slice(1))) return serve(path.slice(1))
    if(get && ['/style.css','/mark.svg'].includes(path)) return serve(path.slice(1))
    if(get && (path==='/new'||/^\/orders(?:\/[a-zA-Z0-9_-]+)?\/?$/.test(path))) {
      if(!user) return redirect('/login?next='+encodeURIComponent(path+url.search))
      return serve(path==='/new'?'new.html':'orders.html')
    }
    if(get && path==='/desk') return operator ? serve('index.html') : redirect(user?'/orders':'/login')
    if(['/api/login','/api/register','/api/desk'].includes(path))
      return send(200,await auth.login(path.slice(5),await input(),res,digest))
    if(path==='/api/confirm') {
      const body=await input()
      return send(200,await enqueue(()=>call.confirm(body)))
    }
    if(path==='/api/logout') {
      await input()
      auth.signOut(res,digest)
      return send(200,{ok:true})
    }
    if(!user) return deny(401)
    if(get && path==='/api/me') return send(200,user)
    if(get && path==='/api/orders/events') return stream('orders')
    if(get && path==='/api/orders') {
      const orders=track.list(user,url.searchParams.get('kind')??'purchase')
      return send(200,{sessionId:user.sessionId,orders,count:orders.length})
    }
    if(get && path.startsWith('/api/orders/')) {
      const [id,suffix,...rest]=path.slice(12).split('/')
      const order=track.detail(user,id)
      if(!suffix && !rest.length) return send(200,{sessionId:user.sessionId,order})
      if(suffix==='history'&&!rest.length) return send(200,{sessionId:user.sessionId,history:order.history})
      return send(404,{error:'Order unavailable.'})
    }
    if(path==='/api/orders') {
      const body=await input()
      const fingerprint=req.headers['x-packpay-session']
      check(!fingerprint||fingerprint===user.sessionId,'Sign in again.',401)
      const draft=await enqueue(()=>{
        check(auth.lookup(digest),'Sign in again.',401)
        const order=track.submit(user,body)
        deskUpdate()
        return order
      })
      return send(201,{id:draft.order.id})
    }
    if(!operator) return deny(404)
    if(get && path==='/api/events') return stream('desk')
    if(path==='/api/desk-tools') {
      if(get) return send(200,call.info())
      const body=await input()
      const result=await enqueue(async()=>{
        check(auth.lookup(digest),'Sign in again.',401)
        if(body.action==='activate') {
          app.activate(track.draft(body.id))
          return {ok:true}
        }
        return call.action(body,'http://'+req.headers.host)
      })
      return send(200,result)
    }
    if(path==='/api/action') {
      const body=await input()
      const updated=await enqueue(async()=>{
        check(auth.lookup(digest),'Sign in again.',401)
        if(body.action==='approve') call.checkDecision()
        if(body.action==='create') {
          check(body.version===app.db.version,'Order changed. Refresh the page.',409)
          app.canOpen(app.db.current)
          app.activate(track.submit(user,body))
        } else await app.action(body)
        return app.state()
      })
      return send(200,updated)
    }
    return false
  }
  return {handle,changed,close,webhook,tick:call.processPlan}
}
