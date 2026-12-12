# PackPay demo API
Local single operator, six tabs (buyer, forwarder, exporter, dispatch, verification, audit). GET /api/state JSON. SSE /api/events sends "message" with version (refetch on changes, don't wipe user input unnecessarily). POST /api/action JSON {action,version, ...fields} using the version from state, Content-Type application/json. Returns new state; non-2xx {error,code} on failure, refetch. GET /api/verify returns {status:'pending'|'verified'|'stop',checks:[{name,ok,detail}],message} with current independent Stripe reads (rehearsal uses simulated records, label that). GET /api/audit attachment JSON full audit. No auth login, loopback only. No inline scripts/styles (strict CSP). public/index.html, app.js, style.css, mark.svg.

State (cents integers, grams integers, timestamps ISO except captureBefore epoch SECONDS)
```
{
  version:1,mode:"rehearsal"|"sandbox", stripeConfigured:boolean, metronomeConfigured:boolean,
  order:{id,po:"PO-1047",sku:"JER-220",lot:"LOT-9",seal:"SEAL-21",
    terms:{revision,minG:950000,maxG:1050000,rateCents:1000,capCents:1050000,currency:"usd",basis:"net",forwarderId,hash},
    ticket:null|{ticket:"WH-902",grossG,tareG,netG,seal,verified,code,hash,payload,signature,observedAt},tickets:[],
    invoice:{revision:"A",grams:1040000,totalCents:1040000,currency,hash},invoices:[],
    approval:null|{paymentId,amountCents,decisionHash,approvedAt,invoiceHash,termsHash,ticketHash,revision}},
  consentAt:null|string,sessionId:null|string,checkoutUrl:null|string,attempt:0,
  payment:{id:null|string,currency:"usd",status:"none"|"creating"|"open"|"requires_capture"|"pending"|"rechecking"|"succeeded"|"canceled"|"failed",amountCapturable:0,amountReceived:0,captureBefore:null|number},
  decision:{code:"AWAITING_EVIDENCE"|"INVALID_EVIDENCE"|"OUTSIDE_TERMS"|"CORRECT_INVOICE"|"REAUTHORIZE"|"AWAITING_APPROVAL"|"READY_TO_CAPTURE", amountCents, correctionCents},
  instruction:null|{amountCents,decisionHash,requestedAt},exception:null|string,
  release:null|{id,at,amountCents,eventId},pickedUpAt:null|string,
  usage:null|{transactionId,status:"simulated"|"queued"|"accepted"|"retry",timestamp,attempts,feeCents:200,receipt:null|string},
  audit:[{seq,at,actor,action,detail:string,hash}], // oldest first
  review:{contract:string,invoice:string,payment:string,model:string,clause:string,source:string, finding:string}
}
```
Actions:
- accept (buyer consents, rehearsal auto authorizes, sandbox navigate to returned checkoutUrl). Open Checkout URL also reusable if open. cancel (open or requires_capture). refresh (reconcile payment, cannot release by itself). accept again after canceled or creating. No browser-supplied payment params.
- ticket with {ticket:"WH-901"|"WH-902"|new WH-number,grossG,tareG,seal,tamper:boolean,reason:string} defaults WH-901=1010-70, WH-902=1040-70. Provide one-click presets incl tampered WH-902 and custom input, preview net. Allow after consent + authorization before instruction. Always supply reason for reweigh. Tampered stored failed. 
- revise (create B from verified in-range weight), approve (exact revision), capture (approval required). Rehearsal auto simulates matching webhook after brief pause. 
- pickup only after release, replay only rehearsal after release, retryUsage if retry, reset only rehearsal starts fresh preserving old runs. All mutations need version. 
- Display clear statuses of mode. User can start server with credentials to change mode. Highlight $700 difference vs $800 uncollected; use independent verifier and visible real-time audit. All screens working at 375px. Fictional names choose consistently.
