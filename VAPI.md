# PackPay buyer calls

Phone calls belong to the operator desk. My Orders has no dialer. Reading an order or its history never dials a number. The only calling provider in this build is Vapi.

## Configure the operator environment

Outbound calling is disabled in rehearsal. In sandbox mode Stripe uses test payments, but a configured Vapi account can place real phone calls and incur charges. Use a destination where the recipient has agreed to this call.

On Windows, `npm start` loads the private file `%LOCALAPPDATA%\PackPay\sandbox.env` or `%PACKPAY_HOME%\sandbox.env` when a custom directory is set. Add each server setting on its own line in `NAME=value` format and restart PackPay. Keep these values out of source control and the browser bundle.

| Setting | Purpose |
| --- | --- |
| `VAPI_API_KEY` | Vapi private server API key for [Create Call](https://docs.vapi.ai/api-reference/calls/create) |
| `VAPI_ASSISTANT_ID` | Dedicated order assistant |
| `VAPI_PHONE_NUMBER_ID` | Outbound phone number authorized for the destination |
| `VAPI_WEBHOOK_SECRET` | Separate randomly generated bearer token shared with the webhook credential |

Provide a public HTTPS route for **POST /webhooks/vapi**. The local server listens on loopback. Forward only this path from a trusted ingress to the intended instance. Preserve the Authorization header. Keep the rest of the local application private. Never expose the operator interface through a general tunnel. “Vapi settings present” checks that the four server values are present. It cannot confirm account access, destination permissions or webhook delivery.

In Vapi, create a [custom bearer credential](https://docs.vapi.ai/server-url/server-authentication) using the webhook secret with the Authorization header and Bearer prefix enabled. Configure the assistant's server URL and the function tool's server URL to use the exact callback path and this credential. Set the assistant's server messages to include `tool-calls` and `end-of-call-report`. The optional `status-update` event is handled when its status is ended. Review the [server event format](https://docs.vapi.ai/server-url/events) before changing those settings.

## Keypad menu

Enable [keypad input](https://docs.vapi.ai/documentation/assistants/conversation-behavior/keypad-input-settings) on the dedicated phone assistant with a short timeout and response triggering enabled. Configure a synchronous function tool named `record_resolution` using the following parameter schema.

```json
{
  "type": "object",
  "properties": {
    "choice": { "type": "string", "enum": ["1", "2", "3"] }
  },
  "required": ["choice"],
  "additionalProperties": false
}
```

Use a prompt such as the following. The server supplies [per-call variables](https://docs.vapi.ai/assistants/assistant-overrides) from the stored order.

> Identify yourself as the automated PackPay order assistant. If speaking to the intended buyer, explain that order {{po}} has {{readyKg}} kg ready out of {{orderedKg}} kg. Ask the buyer to press 1 to propose accepting the ready amount as final, 2 to propose a partial shipment with the rest due later, or 3 to request another weighing. Wait for a single valid keypad entry. Send that digit once to record_resolution. If the tool reports success, explain that the buyer must still confirm separately. Do not ask for a code, password, payment information or card details. Do not announce approval, payment or shipment. Leave no order details on voicemail.

Only the proposed menu choice is accepted. An assistant tool result can be mistaken, so the buyer must confirm independently. The Vapi callback passes the provider call ID and the order and revision bound at call creation. PackPay checks those values against the saved call and rejects unrelated or stale decisions. A completed call or no answer remains pending. The adapter discards transcripts, recordings and free-form text. Separately configure the provider's retention and recording settings for the intended deployment.

## Operator procedure

1. On the operator desk, open **Order queue & buyer calls** and check the active order. An original ordered weight is required. Older orders without this value cannot trigger calls.
2. Before a verified shortage, enter the buyer's number with its country code. Confirm the buyer's permission and select **Enable one automatic call**. The next verified short weight on this order can trigger one attempt while a payment hold is active. Permission expires 24 hours after setup. You can select **Cancel automatic call** before the attempt starts.
3. If a short weight was already recorded, use **Call buyer now** to explicitly place a call. A missed or rejected call can be retried manually with fresh consent. An uncertain result blocks retries. Review the Vapi call log before taking further action.
4. After a keypad response, choose **Create approval link and code**. Give the buyer the code separately. The link and code apply to the current order revision. Creating a replacement invalidates the previous link. The code expires in ten minutes and locks after five failed attempts.

**Local confirmation only.** Open the approval link in a separate private browser window on the computer running PackPay so the buyer can review their selection and enter the code. Sending a loopback link to a remote buyer's phone will not reach this server. The public Vapi callback handles provider events only. PackPay does not send the approval link or code by SMS or email. Never put a code in the assistant prompt, call transcript or My Orders history. Confirming a choice leaves payment capture and shipment handover as separate steps.

## Verification

Run `node --test test/vapi.test.mjs test/calls.test.mjs`. All outbound calls are replaced by a mock transport. The tests cover the one-use plan, signed weights, request validation, ambiguous failures, callback authentication, duplicate handling, all three choices, confirmation codes, simulated capture and pickup. They do not establish provider delivery, account permissions or real phone behavior.
