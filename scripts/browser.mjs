import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import {deskCookie} from './access.mjs'
import { start } from '../server.mjs'
import assert from 'node:assert/strict'
const require=createRequire(import.meta.url)
let chromium
try { chromium=require('playwright').chromium }
catch { chromium=require(path.join(homedir(),'gstack','node_modules','playwright')).chromium }
const root=path.join(import.meta.dirname,'..','artifacts')
await fs.mkdir(root,{recursive:true})
const out = await fs.mkdtemp(path.join(root,'run-'))
const dir = await fs.mkdtemp(path.join(tmpdir(),'packpay-qa-'))
const app = await start({dir,mode:'rehearsal',port:0})
const browser = await chromium.launch({headless:true, timeout:15000})
console.log('REPORT_DIR='+out)
let page
const data=[]
const errors=[]
const timeout=setTimeout(()=>{browser.close();app.close()},90000)
try{
  let viewport='desktop'
  const inspect=async (name,shot=true)=>{
    await page.waitForTimeout(150)
    const record = await page.evaluate(()=>({
      width:innerWidth, total:document.documentElement.scrollWidth,
      h2:document.querySelector('#desk h2')?.innerText,
      url:location.href,
      alert:document.querySelector('#problem:not([hidden])')?.innerText,
      buttons:[...document.querySelectorAll('button')].filter(b=>b.offsetWidth).map(b=>[b.innerText,b.dataset.action||b.id,b.disabled]),
      text:document.body.innerText
    }))
    if(shot) await page.screenshot({path:path.join(out,viewport+'-'+name+'.jpg'),type:'jpeg',quality:84,fullPage:true})
    data.push({name,viewport,...record})
    console.log(name,record.width,record.total,record.h2,record.alert||'',JSON.stringify(record.buttons))
    if(record.width<record.total) errors.push('Overflow: '+name+' '+record.total+' > '+ record.width)
    if(record.alert) errors.push(record.alert)
    return record.text
  }
  const click = async selector => {await page.locator(selector).first().click();await page.waitForTimeout(175)}
  const tab = async name=>{await click('.tabs a[href="#'+name+'"]');assert.equal(await page.locator('.tabs [aria-current=page]').getAttribute('href'),'#'+name)}
  const act = name=>click('button[data-action="'+name+'"]')
  const cookie=await deskCookie(app.url,dir,'rehearsal')
  const state = async ()=>(await fetch(app.url+'/api/state',{headers:{cookie}})).json()
  const context = await browser.newContext({viewport:{width:1390,height:900},locale:'en-US'})
  const [name,value]=cookie.split('=')
  await context.addCookies([{name,value,url:app.url}])
  context.setDefaultTimeout(3500)
  await context.route('**/*',route=>new URL(route.request().url()).origin===app.url?route.continue():route.abort())
  page=await context.newPage()
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())})
  await page.goto(app.url, {waitUntil:'domcontentloaded'})
  await page.locator('#consent input').waitFor()
  assert.equal((await state()).mode,'rehearsal')
  await inspect('buyer')
  viewport='phone'
  await page.setViewportSize({width:375,height:812});await inspect('buyer')
  viewport='desktop';await page.setViewportSize({width:1390,height:900})
  await page.locator('#consent input').check()
  await click('#consent button')
  assert.equal((await state()).payment.status,'requires_capture')
  await tab('forwarder')
  for(const [preset,code] of [['short','OUTSIDE_TERMS'],['tamper','INVALID_EVIDENCE'],['normal','CORRECT_INVOICE']]){
    await click('[data-preset="'+preset+'"]')
    await click('#submit-ticket')
    await inspect('ticket-'+preset,preset==='short')
    assert.equal((await state()).decision.code,code)
  }
  await tab('exporter')
  const draft = await inspect('draft')
  assert.match(draft,/700/)
  viewport='phone'; await page.setViewportSize({width:375,height:812}); await inspect('draft')
  viewport='desktop'; await page.setViewportSize({width:1390,height:900})
  await act('revise')
  await inspect('revised',false)
  await act('approve')
  await inspect('approved')
  await act('capture')
  await tab('dispatch')
  await inspect('pending',false)
  await page.waitForTimeout(1400)
  await inspect('dispatch')
  assert.equal((await state()).release.amountCents,970000)
  await tab('verification')
  await inspect('verification')
  await tab('audit');await inspect('audit');await act('replay');await inspect('replayed',false);assert.equal((await state()).audit.at(-1).action,'Duplicate ignored')
  viewport='phone';await page.setViewportSize({width:375,height:812})
  for (const name of ['buyer','forwarder','exporter','dispatch','verification','audit']) {
    await tab(name);await inspect('paid-'+name,name==='dispatch')
  }
  await tab('dispatch')
  await act('pickup');await click('dialog button[value=confirm]');await inspect('handed',false)
  assert.ok((await state()).pickedUpAt)
  console.log('CONSOLE_ERRORS='+JSON.stringify(errors))
  assert.deepEqual(errors,[])
  console.log('GSTACK_STEP_OK')
}catch(e){
  console.log('ERROR',e.stack)
  if(page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(0,1800))
    await page.screenshot({path:path.join(out,'failure.jpg'),fullPage:true,quality:75,type:'jpeg'})
  }
  process.exitCode=1
}finally{
  clearTimeout(timeout)
  await fs.writeFile(path.join(out,'evidence.json'),JSON.stringify({data,errors},null,2))
  await browser.close()
  await app.close()
  await fs.rm(dir,{recursive:true,force:true,maxRetries:3})
}
