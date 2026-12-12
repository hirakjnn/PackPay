import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cliTransport } from './src/cli.mjs'
import { config } from './server.mjs'
import { createStripe } from './src/stripe.mjs'
import { verify } from './src/verify.mjs'
import { summary } from './src/workflow.mjs'

async function main() {
  const options=config()
  const path=join(options.dir,'sandbox.sqlite')
  if (!existsSync(path)) return {status:'pending',message:'No sandbox order. Rehearsal is excluded.'}
  if (!options.key) options.cli=cliTransport()
  const db=new DatabaseSync(path,{readOnly:true})
  let s
  try {
    const row=db.prepare('SELECT snapshot FROM history ORDER BY seq DESC LIMIT 1').get()
    if (!row) return {status:'pending',message:'No shipment found.'}
    s=JSON.parse(row.snapshot)
    if (s.mode!=='sandbox') throw Error('Expected sandbox evidence.')
    if (s.release) {
      const release=db.prepare('SELECT payload FROM releases WHERE run=? AND payment=?').get(s.order.id,s.payment.id)
      if (release?.payload!==JSON.stringify(s.release)) throw Error('Missing or inconsistent release.')
    }
  } finally { db.close() }
  const api=createStripe({...options,account:s.merchant})
  if (await api.accountId()!==s.merchant) throw Error('Sandbox account mismatch.')
  return verify({session:api.session,intent:api.intent},summary(s))
}

const result=await main().catch(err=>({status:'stop',message:err.message}))
console.log(JSON.stringify(result,null,2))
process.exitCode={verified:0,pending:2,stop:1}[result.status]
