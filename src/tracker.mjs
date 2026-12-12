import { check } from './identity.mjs'
import { initial } from './workflow.mjs'
import { project } from './project.mjs'
import { priceInCents } from './policy.mjs'

const unavailable=()=>check(false,'Order unavailable.',404)
const now=()=>new Date().toISOString()
const validKind=k=>k==='purchase'||k==='sales'

// Registration and activity are separate from the immutable payment ledger.
// No role labels, company names, approvals or callbacks can assign ownership.
export function tracker(ledger,notify) {
  const db=ledger.db
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_register(
      run TEXT PRIMARY KEY, org TEXT NOT NULL, creator TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('purchase','sales')), created TEXT NOT NULL, draft TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS personal_orders ON order_register(org,creator,kind);
    CREATE INDEX IF NOT EXISTS shipment_history ON history(run,seq);
    CREATE TRIGGER IF NOT EXISTS owner_immutable BEFORE UPDATE ON order_register
      BEGIN SELECT RAISE(ABORT,'Immutable registration'); END;
    CREATE TABLE IF NOT EXISTS order_links(
      parent TEXT PRIMARY KEY REFERENCES order_register(run),child TEXT UNIQUE REFERENCES order_register(run));
    CREATE TABLE IF NOT EXISTS order_activity(
      run TEXT REFERENCES order_register(run), revision INTEGER, event_id TEXT, type TEXT, at TEXT,
      grams INTEGER, cents INTEGER, PRIMARY KEY(run,event_id));
  `)
  const find=db.prepare('SELECT * FROM order_register WHERE org=? AND creator=? AND run=?')
  const staff=db.prepare('SELECT * FROM order_register WHERE run=?')
  const history=db.prepare('SELECT seq,at,snapshot FROM history WHERE run=? ORDER BY seq')
  const events=db.prepare('SELECT event_id id,revision,type,at,grams quantityG,cents amountCents FROM order_activity WHERE run=? ORDER BY at,rowid')
  const link=db.prepare('SELECT child FROM order_links WHERE parent=?')
  const inbound=db.prepare('SELECT parent FROM order_links WHERE child=?')
  function changed(id) {
    for(const run of [id,inbound.get(id)?.parent]) {
      if(!run) continue
      const owner=staff.get(run)
      if(owner) notify(owner.org,owner.creator)
    }
  }
  function submit(user,{kind,orderedG,fields}) {
    check(user && validKind(kind) && fields && Object.keys(fields).length,'Provide an order type and complete order details.')
    const s=initial(ledger.current.merchant,ledger.current.mode,fields)
    const {minG,maxG,rateCents}=s.order.terms
    check(Number.isSafeInteger(orderedG) && orderedG>=minG && orderedG<=maxG && priceInCents(orderedG,rateCents)!==null,
      'The ordered weight must be within range and price to a whole cent.')
    const at=now()
    Object.assign(s.order,{kind,orderedG,createdAt:at})
    db.prepare('INSERT INTO order_register VALUES(?,?,?,?,?,?)')
      .run(s.order.id,user.orgId,user.userId,kind,at,JSON.stringify(s))
    changed(s.order.id)
    return s
  }
  function queue() {
    return db.prepare(`SELECT r.run id,r.kind,json_extract(r.draft,'$.order.po') number,
      json_extract(r.draft,'$.order.product') product FROM order_register r
      WHERE NOT EXISTS (SELECT 1 FROM history WHERE run=r.run) ORDER BY r.created`).all()
  }
  function draft(run) {
    const row=staff.get(run)
    if(!row || db.prepare('SELECT 1 FROM history WHERE run=?').get(run)) unavailable()
    return JSON.parse(row.draft)
  }
  function rows(row) {
    const list=history.all(row.run).map(r=>({...r,snapshot:JSON.parse(r.snapshot)}))
    return [{seq:0,at:row.created,snapshot:JSON.parse(row.draft)},...list]
  }
  // This is the only linked projection. Do not expose the supplier's identifiers,
  // prices, call history, customer identity or documents to its buyer.
  function fulfillment(child,revision) {
    const row=staff.get(child)
    if(!row || row.kind!=='sales') return []
    const s=rows(row).at(-1).snapshot
    const result=events.all(child).filter(e=>['ready','pickup','delivery'].includes(e.type)
      && e.revision===(s.trackerRevision??s.order.terms.revision))
    const t=s.order.ticket
    if(t?.verified) {
      result.push({type:'ready',at:t.observedAt,quantityG:t.netG})
      if(s.pickedUpAt) result.push({type:'pickup',at:s.pickedUpAt,quantityG:t.netG})
    }
    return result.map(e=>({...e,id:e.id?'linked-'+e.id:undefined,revision}))
  }
  function read(row) {
    if(!row) unavailable()
    const h=rows(row),s=h.at(-1).snapshot
    const child=link.get(row.run)?.child
    const activity=events.all(row.run)
    if(child && row.kind==='purchase') activity.push(...fulfillment(child,s.trackerRevision??s.order.terms.revision))
    return project(s,h,activity)
  }
  function detail(user,id) { return read(find.get(user.orgId,user.userId,id)) }
  function list(user,kind) {
    check(validKind(kind),'Choose purchase or sales orders.')
    return db.prepare('SELECT * FROM order_register WHERE org=? AND creator=? AND kind=?')
      .all(user.orgId,user.userId,kind).map(row=>{
        const {history,...summary}=read(row)
        return summary
      }).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||b.id.localeCompare(a.id))
  }
  // Trusted integration methods only. No public endpoint accepts arbitrary activity.
  function connect(parent,child) {
    check(staff.get(parent)?.kind==='purchase'&&staff.get(child)?.kind==='sales','Invalid order linkage.')
    db.prepare('INSERT INTO order_links VALUES(?,?)').run(parent,child)
    changed(parent)
  }
  function record(run,{id,revision,type,at,quantityG=null,amountCents=null}) {
    const row=staff.get(run)
    if(!row) return false
    const state=rows(row).at(-1).snapshot
    if(revision!==(state.trackerRevision??state.order.terms.revision)) return false
    check(typeof id==='string'&&id.length>0&&id.length<=200&&Number.isFinite(Date.parse(at))&&
      ['ready','pending','response','partial','final','reweigh','pickup','delivery','capture','vendor'].includes(type),'Invalid update.')
    if(['ready','partial','final','pickup','delivery'].includes(type)) check(Number.isSafeInteger(quantityG)&&quantityG>0,'Invalid quantity.')
    if(['capture','final'].includes(type)) check(Number.isSafeInteger(amountCents)&&amountCents>0,'Invalid amount.')
    const ok=db.prepare('INSERT OR IGNORE INTO order_activity VALUES(?,?,?,?,?,?,?)')
      .run(run,revision,id,type,new Date(at).toISOString(),quantityG,amountCents).changes===1
    if(ok) changed(run)
    return ok
  }
  return {list,detail,submit,changed,draft,queue,connect,record}
}
