import {issueDesk} from '../src/identity.mjs'
import {config} from '../server.mjs'
import {spawn} from 'node:child_process'
export async function deskCookie(url,dir,mode) {
  const res=await fetch(url+'/api/desk',{method:'POST',headers:{origin:url,'content-type':'application/json'},
    body:JSON.stringify({token:issueDesk(dir,mode)})})
  if (!res.ok) throw Error('Desk sign-in failed.')
  return res.headers.get('set-cookie').split(';')[0]
}
if(import.meta.main) {
  const mode=process.argv.includes('--rehearsal')?'rehearsal':'sandbox'
  const {dir}=config()
  const url='http://localhost:'+(process.env.PORT || (mode==='sandbox'?4243:4242))
  const page=await fetch(url+'/login').catch(()=>null)
  if(!page?.ok) throw Error('Start '+(mode==='sandbox'?'Sandbox':'Rehearsal')+'.cmd first.')
  const link=url+'/login#desk='+issueDesk(dir,mode)
  spawn('rundll32.exe',['url.dll,FileProtocolHandler',link],{windowsHide:true,stdio:'ignore'})
}
