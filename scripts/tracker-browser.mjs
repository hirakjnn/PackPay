import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { deskCookie } from './access.mjs'
import { start } from '../server.mjs'

const require = createRequire(import.meta.url)
let chromium
try { chromium = require('playwright').chromium }
catch { chromium = require(join(homedir(), 'gstack', 'node_modules', 'playwright')).chromium }

const artifacts = join(import.meta.dirname, '..', 'artifacts')
await mkdir(artifacts, {recursive:true})
const out = await mkdtemp(join(artifacts, 'tracker-'))
console.log('REPORT_DIR=' + out)
const dir = await mkdtemp(join(tmpdir(), 'packpay-tracker-'))
const desktop = {width:1360, height:960}, phone = {width:375, height:812}
const errors = [], calls = [], writes = []
const vapi = {
  apiKey:'fixture', assistantId:'assistant_fixture', phoneNumberId:'line_fixture', webhookSecret:'local_fixture',
  fetchImpl:async (_,init) => {
    const id = 'fixture_' + (calls.length+1)
    calls.push({...JSON.parse(init.body), id})
    return Response.json({id})
  }
}

let app, browser
try {
  // Explicit options keep this test independent of all configured providers.
  app = await start({dir, mode:'rehearsal', port:0, vapi})
  const url = app.url
  browser = await chromium.launch({headless:true, timeout:15000})
  const context = await browser.newContext({viewport:desktop, locale:'en-US', timezoneId:'America/New_York'})
  context.setDefaultTimeout(6000)
  context.on('weberror', e => errors.push(e.error().message))
  await context.route('**/*', route => {
    const request = route.request(), target = new URL(request.url())
    if (target.origin !== url) {
      errors.push('External request to ' + target.origin)
      return route.abort()
    }
    if (request.method() !== 'GET') writes.push(target.pathname)
    return route.continue()
  })
  const page = await context.newPage()
  const panel = page.locator('#orders')
  const active = () => panel.locator('.order-summary[aria-expanded="true"]')
  const status = text => active().locator('.order-status').getByText(text, {exact:true}).waitFor()
  const pair = async (label, value) => {
    const row = panel.locator('.pairs div').filter({has:page.getByText(label, {exact:true})})
    assert.equal(await row.locator('dd').innerText(), value)
  }
  async function shot(name) {
    await page.evaluate(() => scrollTo(0,0))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width)
    await page.screenshot({path:join(out, name+'.png'), fullPage:true, animations:'disabled'})
  }
  async function register(tab, name) {
    await tab.goto(url+'/login')
    await tab.click('#switch')
    await tab.fill('[name=name]', name)
    await tab.fill('[name=login]', name.toLowerCase())
    await tab.fill('[name=password]', 'temporary-fixture')
    await tab.click('#submit')
    await tab.waitForURL(url+'/orders')
    await tab.locator('.order-empty').waitFor()
    assert.equal(await tab.textContent('#account'), name)
    assert.equal(await tab.locator('#purchase').getAttribute('aria-selected'), 'true')
    assert.match(await tab.innerText('.order-empty'), /haven’t created any purchase orders yet/)
  }
  async function create(kind, po, party, weight, rate) {
    await page.goto(url+'/new')
    await page.check('[value='+kind+']')
    const buyer = kind==='purchase' ? 'Harbor Apparel' : party
    const exporter = kind==='sales' ? 'Harbor Apparel' : party
    const fields = {buyer, exporter, po, sku:'KNT-5', lot:'LT-4', seal:'SEA-7', product:'Cotton jersey',
      orderedKg:weight, minKg:weight-50, maxKg:weight+50, invoiceKg:weight+40, rate}
    for (const [key,value] of Object.entries(fields)) await page.fill('[name='+key+']', String(value))
    await page.click('#save')
    await page.waitForURL('**/orders/*')
    await active().waitFor()
    assert.equal(await active().locator('strong').innerText(), po)
    assert.equal(await active().locator('.counterparty').innerText(), party)
    assert.equal(await page.locator('#'+kind).getAttribute('aria-selected'), 'true')
    return active().getAttribute('data-id')
  }
  async function expand(kind, po) {
    await page.click('#'+kind)
    await panel.locator('.order-summary').filter({hasText:po}).click()
    await active().waitFor()
    assert.equal(await active().locator('strong').innerText(), po)
    await panel.locator('.history').waitFor()
    assert.equal(await panel.locator('form, input, a, button:not(.order-summary)').count(), 0)
  }

  await register(page, 'Alex')
  assert.equal(await page.getByRole('tab').count(), 2)
  await page.click('#sales')
  await panel.getByText(/haven’t created any sales orders yet/).waitFor()
  await create('purchase', 'PO-1280', 'South Coast Textiles', 600, 8.50)
  await create('sales', 'SO-0837', 'Brookline Outfitters', 450, 12)
  const id = await create('purchase', 'PO-1281', 'Tiruppur Mills', 1000, 10)
  assert.deepEqual(await panel.locator('.order-summary strong').allInnerTexts(), ['PO-1281','PO-1280'])
  assert.equal(calls.length, 0)
  console.log('Registration, empty tabs, order entry, counterparties and sorting passed')

  // The separate operator session uses only the local simulator and signed test scale.
  const cookie = await deskCookie(url, dir, 'rehearsal')
  async function local(path, body, headers={cookie}) {
    const res = await fetch(url+path, {method:body?'POST':'GET', redirect:'error',
      headers:{origin:url,'content-type':'application/json',...headers}, body:JSON.stringify(body)})
    const data = await res.json()
    assert.ok(res.ok, path+' '+res.status+' '+(data.error || ''))
    return data
  }
  await local('/api/desk-tools', {action:'activate',id})
  const action = async (action,fields={}) => {
    const {version,mode} = await local('/api/state')
    assert.equal(mode,'rehearsal')
    return local('/api/action',{action,version,...fields})
  }
  await action('accept')
  const weighed = await action('ticket', {grossG:1040000,tareG:70000})
  const revision = weighed.trackerRevision
  await panel.getByText('Awaiting a decision').waitFor()
  await pair('Ready','970 kg')
  await pair('Shipped','0 kg')
  await pair('Remaining','30 kg\nAwaiting a decision')
  await local('/api/desk-tools',{action:'call',consent:true,id,revision,number:'+12025550199'})
  await status('Waiting for buyer confirmation.')
  assert.equal(calls.length, 1)
  const message = {type:'tool-calls', timestamp:Date.now(), call:calls[0],
    toolCallList:[{type:'function',id:'mock_choice',function:{name:'record_resolution',arguments:{choice:'2'}}}]}
  for (let i=0;i<2;i++) await local('/webhooks/vapi',{message},{authorization:'Bearer '+vapi.webhookSecret})
  await status('Response received. Confirmation pending.')
  const invite = await local('/api/desk-tools',{action:'invite',id,revision})
  const confirm = await context.newPage()
  await confirm.goto(invite.url)
  await confirm.fill('[name=code]',invite.code)
  await confirm.click('#confirmation button')
  await confirm.getByText('Decision recorded').waitFor()
  await confirm.close()
  await status('Partial shipment approved.')
  await pair('Remaining','30 kg\nDue later')
  await pair('Shipped','0 kg')
  await pair('Collected','0.00 USD')
  assert.equal(await panel.locator('.history li').filter({hasText:'Response received.'}).count(),1)
  const text = await panel.innerText()
  for (const privateValue of [invite.code,calls[0].customer.number,calls[0].id,invite.url]) assert.ok(!text.includes(privateValue))
  await shot('desktop-purchase')
  console.log('Live signed quantity, mock voice response, replay and separate confirmation passed')

  await action('revise')
  await action('approve')
  await status('Vendor approved. Payment verification pending.')
  await action('capture')
  await status('Payment verified.')
  await action('replay')
  await page.reload()
  await status('Payment verified.')
  await pair('Authorized','10,500.00 USD')
  await pair('Collected','9,700.00 USD')
  await pair('Shipped','0 kg')
  assert.equal(await panel.locator('.history li').filter({hasText:'Payment verified.'}).count(),1)
  await shot('desktop-verified')
  await action('pickup')
  await status('Pickup confirmed.')
  await pair('Shipped','970 kg')
  console.log('Local simulated payment replay, independent collection and pickup passed')

  await page.setViewportSize(phone)
  await expand('sales','SO-0837')
  assert.equal(await panel.locator('.order-summary').count(),1)
  await shot('mobile-sales')
  await expand('purchase','PO-1281')
  await pair('Remaining','30 kg\nDue later')
  await shot('mobile-purchase')
  await page.evaluate(() => scrollTo(0,document.body.scrollHeight))
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('h1, [role=tab]')].every(e => {
    const rect=e.getBoundingClientRect()
    return rect.top>=0 && rect.bottom<=innerHeight
  })))
  await active().click()
  await panel.locator('.history').waitFor({state:'detached'})
  await shot('mobile-collapsed')
  await page.setViewportSize(desktop)
  await expand('sales','SO-0837')
  await shot('desktop-sales')
  assert.deepEqual(writes,['/api/register','/api/orders','/api/orders','/api/orders','/api/confirm','/api/confirm'])
  assert.equal(calls.length,1)
  console.log('Desktop and phone expansion, collapse, pinned tabs and read-only tracker passed')

  const draft = await context.newPage()
  await draft.goto(url+'/new')
  await draft.fill('[name=buyer]','Private draft')
  const second = await context.newPage()
  await register(second,'Jordan')
  await page.waitForFunction(() => !document.body.innerText.includes('SO-0837') && !document.body.innerText.includes('Alex'))
  await draft.waitForFunction(() => !document.querySelector('[name=buyer]')?.value)
  await second.goto(url+'/orders/'+id)
  await second.getByText('Order unavailable.').waitFor()
  assert.doesNotMatch(await second.innerText('body'), /PO-1281|Tiruppur Mills|Alex/)
  await second.click('#logout')
  await second.waitForURL(url+'/login')
  assert.deepEqual(errors,[])
  console.log('Account change, draft clearing, private direct links and sign-out passed')
  console.log('TRACKER_BROWSER_OK')
} finally {
  await browser?.close()
  await app?.close()
  await rm(dir,{recursive:true,force:true,maxRetries:3})
}
