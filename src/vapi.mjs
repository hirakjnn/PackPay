import { createHash, timingSafeEqual } from 'node:crypto'

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_:-]{1,160}$/.test(value)
const validRevision = value => (Number.isSafeInteger(value) && value > 0) || validId(value)
const digest = value => createHash('sha256').update(value).digest()
const choices = new Map([['1','final'], ['2','partial'], ['3','reweigh']])
const nonempty = value => typeof value === 'string' && !!value && !/\s/.test(value)

function fail(code, status) {
  throw Object.assign(new Error(code), {code, status, client:true})
}

// Only a nominated menu option can become a proposal. A tool's arguments can
// never identify an order, set a quantity, approve a payment or supply an OTP.
function toolChoice(tools) {
  if (tools.length !== 1) return null
  const fn=tools[0]?.function
  if (fn?.name!=='record_resolution' || tools[0].type!=='function') return null
  let args=fn.arguments
  if (typeof args==='string') {
    try { args=JSON.parse(args) } catch { return null }
  }
  if (!args || Object.keys(args).length!==1) return null
  return choices.get(args.choice) ?? null
}

function matches(event, stored) {
  return !!(event && stored && event.type!=='ignored' && event.callId===stored.callId &&
    event.orderId===stored.orderId && String(event.revision)===String(stored.revision))
}

function reply(event, accepted=false) {
  if (!event?.toolCallIds?.length) return {received:true}
  const saved = accepted===true && event.type==='response'
  return {results:event.toolCallIds.map(toolCallId=>({
    toolCallId, result:saved?'Response saved. Confirmation is still required.':'Response not saved. Ask the operator for assistance.'
  }))}
}

export function createVapi({apiKey,assistantId,phoneNumberId,webhookSecret,fetchImpl=fetch}={}) {
  const configured=[apiKey,assistantId,phoneNumberId,webhookSecret].every(nonempty)
  async function start({number,orderId,revision,po,readyG,orderedG}) {
    if (!configured) fail('VAPI_NOT_CONFIGURED',503)
    if (typeof number!=='string' || !/^\+[1-9]\d{7,14}$/.test(number)) fail('INVALID_PHONE_NUMBER',400)
    if (!validId(orderId) || !validRevision(revision) || !validId(po) ||
        ![readyG,orderedG].every(n=>Number.isSafeInteger(n) && n>0)) fail('INVALID_CALL_CONTEXT',400)
    const variableValues={orderId,revision,po,readyKg:String(readyG/1000),orderedKg:String(orderedG/1000)}
    // A lost response can still mean a call was placed. Never auto-redial.
    let response, data
    try {
      response=await fetchImpl('https://api.vapi.ai/call',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},
        body:JSON.stringify({assistantId,phoneNumberId,customer:{number},assistantOverrides:{variableValues}})
      })
      if (response.ok) data=await response.json()
    } catch { fail('VAPI_CALL_UNCERTAIN',502) }
    if (!response.ok && response.status>=400 && response.status<500) fail('VAPI_CALL_REJECTED',502)
    if (!validId(data?.id)) fail('VAPI_CALL_UNCERTAIN',502)
    return {callId:data.id}
  }

  function event(raw,headers) {
    const authorization=headers?.authorization ?? headers?.get?.('authorization')
    if (!nonempty(webhookSecret) || typeof authorization!=='string' ||
        !timingSafeEqual(digest(authorization),digest('Bearer '+webhookSecret)))
      fail('VAPI_UNAUTHORIZED',401)
    let msg
    try { msg=JSON.parse(raw.toString('utf8')).message }
    catch { fail('INVALID_VAPI_MESSAGE',400) }
    if (!msg || typeof msg.type!=='string') fail('INVALID_VAPI_MESSAGE',400)
    const tool=msg.type==='tool-calls'
    if (!tool && msg.type!=='end-of-call-report' && !(msg.type==='status-update' && msg.status==='ended')) return null
    const tools=tool?msg.toolCallList:[]
    if (!Array.isArray(tools) || (tool && !tools.length) || tools.some(t=>!validId(t?.id)))
      fail('INVALID_VAPI_TOOL',400)
    const toolCallIds=tools.map(t=>t.id)
    const call=msg.call
    const {orderId,revision}=call?.assistantOverrides?.variableValues ?? {}
    if (!validId(call?.id) || !validId(orderId) || !validRevision(revision) ||
        (call.assistantId && call.assistantId!==assistantId) ||
        (call.phoneNumberId && call.phoneNumberId!==phoneNumberId))
      return tool?{type:'ignored',toolCallIds}:null
    const time=msg.timestamp
    if (!Number.isSafeInteger(time) || time<1 || time>Date.now()+60_000) fail('INVALID_VAPI_TIME',400)
    const resolution=tool?toolChoice(tools):null
    const type=tool?(resolution?'response':'ignored'):'pending'
    // Dedupe retries even if Vapi changes the envelope timestamp or tool ID.
    // A second decision requires a fresh operator-initiated call.
    const eventId='vapi_'+digest(JSON.stringify([call.id,orderId,String(revision),type])).toString('hex')
    return {callId:call.id,eventId,at:new Date(time).toISOString(),type,resolution,orderId,revision,toolCallIds}
  }
  return Object.freeze({configured,start,event,matches,reply})
}
