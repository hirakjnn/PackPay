import {randomInt,randomBytes,timingSafeEqual,createCipheriv,createDecipheriv} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {check,hash,randomToken} from './identity.mjs'
import {priceInCents,verifyTicket} from './policy.mjs'

const time=()=>new Date().toISOString()
const secureEqual=(a,b)=>timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)))

// This queue is populated by an operator for a particular order before weighing.
// A ticket transition (never a page read) consumes the consent once.
export function calls(ledger,tracker,vapi,dir,notify) {
  const db=ledger.db
  db.exec(`
    CREATE TABLE IF NOT EXISTS call_plans(run TEXT PRIMARY KEY, contact BLOB, expires INTEGER);
    CREATE TABLE IF NOT EXISTS buyer_calls(
      run TEXT, revision INTEGER, call_id TEXT UNIQUE, phase TEXT NOT NULL, decision TEXT,
      started TEXT, changed TEXT, PRIMARY KEY(run,revision));
    CREATE TABLE IF NOT EXISTS confirmations(
      token TEXT PRIMARY KEY,run TEXT,revision INTEGER,call_id TEXT, verifier TEXT, expiry INTEGER, attempts INTEGER);
    UPDATE buyer_calls SET phase='review' WHERE phase='starting';
  `)
  const keyPath=join(dir,'contact.key')
  function protect(number) {
    if(!existsSync(keyPath)) writeFileSync(keyPath,randomBytes(32),{flag:'wx',mode:0o600})
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',readFileSync(keyPath),iv)
    const data=Buffer.concat([cipher.update(number),cipher.final()])
    return Buffer.concat([iv,cipher.getAuthTag(),data])
  }
  function decrypt(blob) {
    const d=createDecipheriv('aes-256-gcm',readFileSync(keyPath),blob.subarray(0,12))
    d.setAuthTag(blob.subarray(12,28))
    return Buffer.concat([d.update(blob.subarray(28)),d.final()]).toString()
  }
  function current() {
    const s=ledger.current,o=s.order,t=o.ticket
    return {id:o.id,number:o.po,revision:s.trackerRevision??o.terms.revision,
      readyG:t?.verified?t.netG:null,orderedG:o.orderedG??null}
  }
  function active(c) {return db.prepare('SELECT * FROM buyer_calls WHERE run=? AND revision=?').get(c.id,c.revision)}
  function plan(c) {return db.prepare('SELECT contact FROM call_plans WHERE run=? AND expires>?').get(c.id,Date.now())}
  function eligible(c) {
    const s=ledger.current
    return c.readyG>0 && c.readyG<c.orderedG && !s.order.approval && !s.instruction && !s.exception &&
      s.payment.status==='requires_capture' && verifyTicket(s.order,s.order.ticket,s.order.enrollment)
  }
  function canArm(c) {
    const s=ledger.current
    return c.orderedG>0 && !(c.readyG>0 && c.readyG<c.orderedG) && !active(c) && !plan(c)
      && !s.instruction && !s.order.approval && !s.exception && !s.release && s.payment.status!=='canceled'
  }
  function checkDecision() {
    const c=current(),row=active(c)
    if(!eligible(c) || (!row && !plan(c))) return
    check(row?.phase==='confirmed','Wait for separate buyer confirmation before approving the invoice.',409)
    check(row.decision!=='reweigh','Record a new weight ticket before approving the invoice.',409)
  }
  function info() {
    const c=current(),row=active(c)
    return {queue:tracker.queue(),current:c,configured:vapi.configured,armed:!!plan(c),canArm:canArm(c),
      canDial:eligible(c)&&(!row || ['failed','unanswered'].includes(row.phase)),
      call:row?{status:row.phase,resolution:row.decision}:null}
  }
  function validateNumber(number) {
    check(vapi.configured,'Vapi is not configured.',503)
    check(typeof number==='string' && /^\+[1-9]\d{7,14}$/.test(number),'Use an international number with country code.')
  }
  async function dial(c,number,automatic=false) {
    validateNumber(number)
    const old=active(c)
    check(eligible(c)&&(!old || (!automatic && ['failed','unanswered'].includes(old.phase))),'This ticket cannot start a call.',409)
    const at=time()
    // Commit the attempt before contacting Vapi. Never retry an uncertain network result.
    db.prepare("INSERT OR REPLACE INTO buyer_calls VALUES(?,?,NULL,'starting',NULL,?,?)").run(c.id,c.revision,at,at)
    db.prepare('DELETE FROM call_plans WHERE run=?').run(c.id)
    try {
      const {callId}=await vapi.start({number,orderId:c.id,revision:c.revision,po:c.number,readyG:c.readyG,orderedG:c.orderedG})
      db.prepare("UPDATE buyer_calls SET call_id=?,phase='pending' WHERE run=? AND revision=?").run(callId,c.id,c.revision)
      tracker.record(c.id,{id:'pending-'+c.revision,revision:c.revision,at,type:'pending'})
    } catch(err) {
      db.prepare('UPDATE buyer_calls SET phase=? WHERE run=? AND revision=?')
        .run(err.code==='VAPI_CALL_REJECTED'?'failed':'review',c.id,c.revision)
      throw err
    } finally {notify()}
  }
  async function processPlan() {
    const c=current()
    if (!vapi.configured || !plan(c) || !eligible(c) || active(c)) return
    const saved=plan(c)
    if(saved) await dial(c,decrypt(saved.contact),true)
  }
  function callback(e) {
    const c=current(),row=active(c)
    if(!row || !vapi.matches(e,{callId:row.call_id,orderId:c.id,revision:c.revision}) || !eligible(c)) return false
    if (row.phase==='response'||row.phase==='confirmed') return e.type==='response' && e.resolution===row.decision
    if(!['pending','unanswered'].includes(row.phase) || Date.parse(e.at)<Date.parse(row.started)) return false
    if(e.type==='pending' && row.phase==='unanswered') return true
    const phase=e.type==='response'?'response':'unanswered'
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('UPDATE buyer_calls SET phase=?,decision=?,changed=? WHERE call_id=?').run(phase,e.resolution,e.at,row.call_id)
      if(phase==='response') tracker.record(c.id,{id:e.eventId,revision:c.revision,at:e.at,type:'response'})
      db.exec('COMMIT')
    } catch(err) {db.exec('ROLLBACK');throw err}
    notify()
    return true
  }
  async function action(body,origin) {
    const c=current()
    check(body.id===c.id && body.revision===c.revision,'Refresh the order and try again.',409)
    if(['arm','call'].includes(body.action)) check(body.consent===true,'Confirm buyer consent first.')
    if(body.action==='disarm') {
      check(db.prepare('DELETE FROM call_plans WHERE run=?').run(c.id).changes===1,'This call is no longer scheduled.',409)
    } else if(body.action==='arm') {
      validateNumber(body.number)
      check(canArm(c),
        'Choose an order awaiting a new weight ticket.',409)
      db.prepare('INSERT OR REPLACE INTO call_plans VALUES(?,?,?)').run(c.id,protect(body.number),Date.now()+86400000)
    } else if (body.action==='call') await dial(c,body.number)
    else if (body.action==='invite') {
      const row=active(c)
      check(eligible(c)&&row?.phase==='response','A current phone selection is required.',409)
      const token=randomToken(),code=String(randomInt(100000,1000000))
      db.prepare('DELETE FROM confirmations WHERE run=? OR expiry<=?').run(c.id,Date.now())
      db.prepare('INSERT INTO confirmations VALUES(?,?,?,?,?,?,0)').run(hash(token),c.id,c.revision,row.call_id,hash(token+code),Date.now()+600000)
      return {url:origin+'/confirm#'+token,code}
    } else check(false,'Unsupported action.')
    notify()
    return {ok:true}
  }
  function confirm({token,code}) {
    const c=current(),row=active(c)
    const item=typeof token==='string' && db.prepare('SELECT * FROM confirmations WHERE token=?').get(hash(token))
    check(eligible(c) && row?.phase==='response' && item && item.call_id===row.call_id && item.run===c.id &&
      item.revision===c.revision && item.expiry>Date.now() && item.attempts<5,'Approval unavailable.',404)
    const amountCents=priceInCents(c.readyG,ledger.current.order.terms.rateCents)
    check(amountCents || row.decision==='reweigh','The price requires review.',409)
    if(code===undefined) return {resolution:row.decision,number:c.number,readyG:c.readyG,orderedG:c.orderedG,amountCents}
    if(typeof code!=='string' || !secureEqual(item.verifier,hash(token+code))) {
      db.prepare('UPDATE confirmations SET attempts=attempts+1 WHERE token=?').run(item.token)
      check(false,'Invalid code.',400)
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const ok=tracker.record(c.id,{id:'confirmed-'+c.revision,revision:c.revision,type:row.decision,
        at:time(),quantityG:c.readyG,amountCents})
      check(ok,'Decision already recorded.',409)
      db.prepare("UPDATE buyer_calls SET phase='confirmed' WHERE call_id=?").run(row.call_id)
      db.prepare('DELETE FROM confirmations WHERE token=?').run(item.token)
      db.exec('COMMIT')
    } catch(err) {db.exec('ROLLBACK');throw err}
    notify()
    return {ok:true}
  }
  function cleanup() {
    db.prepare('DELETE FROM call_plans WHERE expires<=? OR run<>? OR ?').run(Date.now(),ledger.current.order.id,
      Number(!!ledger.current.instruction || ledger.current.payment.status==='canceled'))
    db.prepare('DELETE FROM confirmations WHERE expiry<=? OR run<>?').run(Date.now(),ledger.current.order.id)
  }
  cleanup()
  return {info,callback,action,confirm,processPlan,checkDecision,cleanup}
}
