// A deliberately separate provider. It never receives a Stripe key or calls a network API.
const address = {country:'US',postal_code:'10001',city:'New York',state:'NY',line1:'100 Demo Ave'}
const person = {name:'Demo Buyer',address}

export function rehearsal(s) {
  const {id:orderId,po,sku,lot,seal,terms} = s.order
  const metadata = {orderId,po,sku,lot,seal}
  const suffix = orderId.replaceAll('-','')+'_'+s.attempt
  const sessionId = 'cs_test_sim_'+suffix
  const paymentId = 'pi_sim_'+suffix
  const deadline = s.payment.captureBefore || Math.floor(Date.now()/1000) + 6*86400
  function intent(status, amount = 0) {
    return {
      id:paymentId,object:'payment_intent',metadata,livemode:false,currency:'usd',
      amount:terms.capCents,amount_received:amount,capture_method:'manual',status,
      amount_capturable:status==='requires_capture'?terms.capCents:0,
      latest_charge:{
        id:'ch_sim_'+suffix,object:'charge',payment_intent:paymentId,livemode:false,
        currency:'usd',amount:terms.capCents,paid:true,captured:status==='succeeded',
        amount_captured:amount,amount_refunded:0,refunded:false,disputed:false,
        payment_method_details:{type:'card',card:{capture_before:deadline}}
      }
    }
  }
  return {
    accountId: async ()=>'local',
    checkout: async ()=>({id:sessionId,url:null}),
    session: async ()=>({
      id:sessionId,object:'checkout.session',livemode:false,mode:'payment',status:'complete',
      client_reference_id:orderId,metadata,amount_total:terms.capCents,currency:'usd',
      payment_status:s.instruction?'paid':'unpaid',payment_intent:paymentId,
      customer_details:person,collected_information:{shipping_details:person}
    }),
    intent: async ()=>s.instruction ? intent('succeeded',s.instruction.amountCents) :
      intent(s.payment.status==='canceled'?'canceled':'requires_capture'),
    capture: async (id,amount)=>intent('succeeded',amount),
    cancel: async ()=>intent('canceled')
  }
}
