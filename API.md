# PackPay demo API

Use the running server's loopback origin. Browser POSTs require a matching `Origin` and `Content-Type: application/json`. Errors return a non-2xx status with `error` and sometimes `code`. Use integer cents and grams. Timestamps are ISO strings except `captureBefore`, in Unix seconds.

## Sessions and My Orders

| Route | Behavior |
| --- | --- |
| `POST /api/register`, `POST /api/login` | Send `{login,password}` plus `name` for registration. A successful response starts an eight-hour session in an HttpOnly cookie. |
| `GET /api/me`, `POST /api/logout` | Read the active identity or send `{}` to end its session. Clear prior results on account changes. |
| `POST /api/orders` | The separate `/new` form sends `{kind,orderedG,fields}` and its `X-PackPay-Session` identifier. Returns `{id}` with status 201 and queues the order. |
| `GET /api/orders?kind=purchase` | Returns `{sessionId,orders,count}` newest first. Use `kind=sales` for the second tab. |
| `GET /api/orders/{id}`, `GET /api/orders/{id}/history` | Return the order with its timeline or just the timeline, alongside `sessionId`. Missing and inaccessible orders return the same 404. |
| `GET /api/orders/events` | Server-sent messages signal `changed` or `signed-out`. Refetch the open list and detail after changes. |

The server takes organization and creator IDs from the session. Unresolved legacy orders stay private. Linked sales orders contribute only fulfillment activity through an authorized purchase order. Reads never initiate calls, confirmations or payments.

Order `fields` are `po`, `sku`, `lot`, `seal`, `product`, `buyer`, `exporter`, `minG`, `maxG`, `invoiceG` and `rateCents`. The ordered weight must fall within range and price to whole cents.

## Operator desk

The [Windows launchers](SETUP.md) exchange a one-use local token at `POST /api/desk`. The desk at `/desk` requires the operator role. Member registration grants no desk access.

- `GET /api/state` returns the active shipment. `GET /api/events` streams versions and named `desk-update` events for the queue and calls.
- `POST /api/action` accepts `{action,version,...fields}` and returns the updated state. Use the latest version from the server.
- `GET /api/verify` returns `{status,checks,message,mode}` using independent Stripe reads in sandbox and simulated records in rehearsal. Status is `pending`, `verified` or `stop`. `GET /api/audit` downloads the active audit. `GET /api/operations` summarizes the ledger.
- `GET /api/desk-tools` returns the queue, active order, call status and eligibility flags. Send `POST /api/desk-tools` with `{action:"activate",id}` to open a queued order.

## Calls and provider events

Use `POST /api/desk-tools` with the current `id`, `revision` and an action. Both `arm` and `call` require the buyer's international `number` and `consent:true`. The first allows one attempt on the next eligible verified shortage within 24 hours. The second requests an immediate call for an existing shortage. Use `disarm` to cancel an unused plan.

After a response, `invite` returns `{url,code}` for the local `/confirm` page. `POST /api/confirm` with `{token}` previews the choice. Sending `{token,code}` confirms it once within ten minutes. Five failed attempts lock the code. Confirmation alone leaves funds and shipment status unchanged.

Stripe events use `POST /webhook` with the Stripe signature. [Vapi callbacks](VAPI.md) use `POST /webhooks/vapi` with the configured bearer credential. Call ID, order and revision must match. A call ending cannot approve a selection.

## Example operator state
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
## Operator actions

- `create` with `{kind,orderedG,fields}` starts an operator-owned order when the active shipment can be replaced.
- `accept` records consent. Open the returned `checkoutUrl` in sandbox. Rehearsal simulates authorization. Use `cancel` for an open session or active hold. `refresh` reconciles payment status without releasing goods.
- `ticket` records the warehouse reading after authorization. Supply `grossG`, `tareG`, `ticket`, `seal` and a reweigh `reason`. The simulator supports `tamper:true` to test signature rejection.
- `revise` corrects the invoice against a verified in-range weight. Resolve any active call first or reweigh when requested. Use `approve` for the exact revision, then `capture`. Release requires a matching payment event.
- `pickup` records handover after release. `retryUsage` retries an eligible billing job. Rehearsal also supports `replay` after release and `reset` for a fresh run while retaining history.
