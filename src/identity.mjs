import {randomBytes,randomUUID,timingSafeEqual,createHash,scrypt} from 'node:crypto'
import {promisify} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'

export const randomToken=()=>randomBytes(32).toString('hex')
export const hash=s=>createHash('sha256').update(s).digest('hex')
const derive=(password,salt)=>promisify(scrypt)(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024})
export function check(ok,message='Unavailable',status=400) {
  if(!ok) throw Object.assign(Error(message),{httpStatus:status})
}

// Only the machine operator can mint a short-lived single-use desk link.
// A tracker registration never confers access to the shared fulfillment desk.
export function issueDesk(dir,mode) {
  check(['sandbox','rehearsal'].includes(mode))
  const db=new DatabaseSync(join(dir,mode+'.sqlite'))
  try {
    const token=randomToken()
    db.prepare('INSERT INTO desk_access VALUES(?,?)').run(hash(token),Date.now()+120000)
    return token
  } finally {db.close()}
}
export function identity(db,mode,onRevoke,attempts=new Map()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users(
      user_id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL, login TEXT UNIQUE,
      salt TEXT, verifier BLOB, role TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(
      digest TEXT PRIMARY KEY, user_id TEXT REFERENCES users, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS desk_access(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_local_operator ON users(role) WHERE role='operator';
  `)
  db.prepare("INSERT OR IGNORE INTO users(user_id,org,name,role) VALUES(?,?,?,'operator')")
    .run(randomUUID(),randomUUID(),'Local operator')
  const cookie='packpay_'+mode
  const secure=mode==='cloud'?'; Secure':''
  function lookup(digest) {
    const user=db.prepare(`SELECT u.user_id userId,u.org orgId,u.name,u.role FROM users u
      JOIN sessions s ON u.user_id=s.user_id WHERE s.digest=? AND s.expires>?`).get(digest,Date.now())
    return user?{...user,sessionId:hash(digest).slice(0,32)}:null
  }
  function from(req) {
    const header=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(cookie+'='))
    const digest=hash(header?.slice(cookie.length+1) || '')
    return {digest,user:lookup(digest)}
  }
  function signOut(res,digest) {
    db.prepare('DELETE FROM sessions WHERE digest=? OR expires<=?').run(digest,Date.now())
    onRevoke(digest)
    res.setHeader('Set-Cookie',cookie+'=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax'+secure)
  }
  async function login(kind,body,res,digest) {
    let userId
    if (kind==='desk') {
      check(typeof body.token==='string' && db.prepare('DELETE FROM desk_access WHERE digest=? AND expires>?').run(hash(body.token),Date.now()).changes===1,
        'Desk link expired. Open the desk from this computer again.',401)
      userId=db.prepare("SELECT user_id FROM users WHERE role='operator'").get().user_id
    } else {
      const login=typeof body.login==='string'?body.login.trim().toLowerCase():''
      check(/^[a-z0-9._@+-]{3,100}$/.test(login),'Use a username or email between 3 and 100 characters.')
      check(typeof body.password==='string'&&body.password.length>=10&&body.password.length<=256,'Use a password of 10 to 256 characters.')
      const bucket=(attempts.get(login)||[]).filter(at=>Date.now()-at<60000)
      check(bucket.length<8,'Please wait one minute before trying again.',429)
      attempts.set(login,[...bucket,Date.now()])
      const row=db.prepare('SELECT * FROM users WHERE login=?').get(login)
      const salt=row?.salt || randomToken()
      const key=await derive(body.password,salt)
      if (kind==='register') {
        check(typeof body.name==='string'&&body.name.trim().length>0&&body.name.length<=80,'Enter your name.')
        userId=randomUUID()
        check(db.prepare("INSERT OR IGNORE INTO users VALUES(?,?,?,?,?,?,'member')")
          .run(userId,randomUUID(),body.name.trim(),login,salt,key).changes===1,'Choose a different username.',409)
      } else {
        check(row && timingSafeEqual(key,row.verifier),'Sign-in details did not match.',401)
        userId=row.user_id
      }
      attempts.delete(login)
    }
    signOut(res,digest)
    const token=randomToken()
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token),userId,Date.now()+8*3600000)
    res.setHeader('Set-Cookie',cookie+'='+token+'; Max-Age=28800; Path=/; HttpOnly; SameSite=Lax'+secure)
    return lookup(hash(token))
  }
  return {from,lookup,login,signOut}
}
