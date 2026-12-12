export function newUsage(s,customerId,at,enabled) {
  return {
    transactionId:'check_'+s.order.id, customerId:customerId || 'importer_us_01',
    status:enabled ? 'queued':'simulated', timestamp:at, attempts:0, feeCents:200, receipt:null
  }
}

export async function deliver(job, token, fetchImpl=fetch) {
  if (!token || !['queued','retry'].includes(job.status)) throw Error('Usage job is not deliverable')
  const payload = [{
    transaction_id:job.transactionId,customer_id:job.customerId,event_type:'shipment_checked',
    timestamp:job.timestamp,properties:{checks:1}
  }]
  job.attempts++
  try {
    const res = await fetchImpl('https://api.metronome.com/v1/ingest',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(payload)
    })
    if (res.status!==200) throw Error('Delivery failed')
    const request = res.headers.get('x-request-id')
    job.receipt = 'HTTP 200 · '+(request || new Date().toISOString())
    job.status = 'accepted'
    job.nextAttempt = null
  } catch {
    job.status='retry'
    job.nextAttempt=Date.now()+Math.min(3600000,30000 * 2**(job.attempts-1))
  }
}
