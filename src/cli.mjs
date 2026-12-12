import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const run=promisify(execFile)
const installed=join(process.env.LOCALAPPDATA || '', 'Microsoft','WinGet','Packages',
  'Stripe.StripeCli_Microsoft.Winget.Source_8wekyb3d8bbwe','stripe.exe')
export const executable=process.platform==='win32' ? existsSync(installed)?installed:'stripe.exe' : 'stripe'
export const profile=['--project-name','packpay']

// No credentials or secret config are read into the application. The CLI uses its
// own local profile and defaults to test mode. Do not accept arbitrary CLI options.
export function cliEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(STRIPE_|METRONOME_|PACKPAY_MODE)/i.test(name)))
}
export function cliTransport(execute=run) {
  return async function send(url,{method,headers,body,signal}) {
    const u=new URL(url)
    const get=method==='GET'
    const path=get?/^\/v1\/(account|checkout\/sessions\/cs_test_[\w-]+|payment_intents\/pi_[\w-]+)$/:
      /^\/v1\/(checkout\/sessions(\/cs_test_[\w-]+\/expire)?|payment_intents\/pi_[\w-]+\/(capture|cancel))$/
    if (u.origin!=='https://api.stripe.com' || !['GET','POST'].includes(method) || !path.test(u.pathname))
      throw Error('Unsupported Stripe operation')
    const args=[method.toLowerCase(),u.pathname,...profile,'--stripe-version',headers['Stripe-Version']]
    if (!get) args.push('--confirm','--idempotency',headers['Idempotency-Key'])
    for(const [name,value] of new URLSearchParams(get?u.search:body)) args.push('-d',name+'='+value)
    const opts={env:cliEnv(),timeout:18000,windowsHide:true,signal,maxBuffer:4*1024*1024}
    let stdout
    try { ({stdout}=await execute(executable,args,opts)) }
    catch (err) {
      if (!err.stdout) throw Error('Unable to reach Stripe CLI')
      stdout=err.stdout
    }
    const obj=JSON.parse(stdout)
    if (obj.error) {
      const status={authentication_error:401,permission_error:403,rate_limit_error:429,api_error:502}[obj.error.type] || 400
      return Response.json({error:true},{status})
    }
    return Response.json(obj)
  }
}
