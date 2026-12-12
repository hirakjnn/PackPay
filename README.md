# PackPay

A buyer agrees to the pricing rule before dispatch. The forwarder weighs the lot, the exporter approves a specific invoice revision, and the warehouse waits for payment evidence. This build covers the single shipment in the [CTO blueprint](PackPay_CTO_Blueprint.pdf).

## Start here

- **[Open the Stripe sandbox desk](http://localhost:4243)**. Restart it with **Sandbox.cmd** or `npm.cmd start`. The app uses the authenticated Stripe CLI profile named `packpay`. See [SETUP.md](SETUP.md) for sign-in and test card instructions.
- **New order** creates a purchase order with its own parties, seal, price, weight range and draft. Only one shipment is active at a time. **Operations** reads the SQLite ledger, including archived shipments, verified webhook receipts, persisted capture commands, clearances, audit integrity and usage.
- **Rehearsal.cmd** opens an independent [offline demo](http://localhost:4242) with simulated payments.
- The **Verification** tab runs the read-only check. `node verify.mjs` checks only the local sandbox ledger. Its exit codes are 0 for verified, 2 for pending, and 1 for review.

## The 90-second walkthrough

| View | Operator action | Expected result |
| --- | --- | --- |
| Buyer | Accept PO-1047. Complete hosted Checkout in sandbox mode. | $10,500 authorized, $0 collected. Never infer payment from the return page. |
| Forwarder | Sign WH-901, try an edited ticket, then sign WH-902. | 940 kg is too little. An edited signature fails. 1,040 kg gross less 70 kg packaging yields 970 kg net. |
| Exporter | Inspect invoice A, save B, approve B, then request capture. | The $10,400 draft includes $700 of packaging. The only eligible charge is $9,700. |
| Dispatch | Wait for the success event. Check the release ID and seal. | One clearance, $800 unused authorization, one $2 software check. Record handover separately. |
| Verification | Compare the linked session, payment, card charge, net weight and release. | The verifier only reads records. A pending result cannot initiate a payment. |
| Audit trail | Replay a simulated duplicate in rehearsal and download the history. | A new audit entry without another clearance or usage row. |

## What the evidence covers

PackPay created and expired an unpaid $10,500 Checkout Session on the connected account and processed its signed expiration webhook. A separate sandbox Visa PaymentIntent authorized $10,500 and captured $9,700. In [Operations](http://localhost:4243/#operations), select **Check directly with Stripe** to read that charge again. It cannot clear any warehouse shipment. To exercise the full path, enter the test card in a new hosted Checkout Session and follow the walkthrough above.

The earlier [Stripe sandbox readback](sandbox-check.json) is a dated, redacted record from a separate hosted test session. It cannot authorize the local order. Its creation request specified manual capture. At the last read the session was open and unpaid. The separate New York tax calculation returned `not_collecting`. The fictional US test merchant has no active tax registrations. This setup does not establish eligibility for an Indian exporter.

Run `npm.cmd test` for policy, HTTP, signature, persistence, retry, billing and verifier tests. The suite uses isolated databases, signed test fixtures and simulated provider responses. Run `npm.cmd run test:browser` with Playwright and Chromium available locally or in the user's gstack installation for the six-view walkthrough. Browser evidence is written to the ignored artifacts folder. The browser test permits only loopback requests.

## Implementation boundaries

- Node serves the six role views. SQLite maintains separate rehearsal and sandbox databases outside OneDrive. Each transition writes a hash-linked snapshot. Release and usage are atomic. The audit chain detects accidental edits but is not independently notarized.
- A local Naive Bayes model trained on example clauses classifies the weight basis. The invoice reviewer compares seeded invoice fields with signed weights, cites the pricing clause and explains differences. The server independently computes integer cents. The payment investigator reads a limited status summary. This demo does not parse arbitrary uploaded documents.
- The warehouse simulator signs locally with Ed25519. This checks integrity and order linkage. The operator controls all four roles and the scale simulator. A pilot needs individual authentication, independent key custody, calibrated scales and a physical handover procedure.
- Stripe sandbox requests use the test merchant directly. The signing secret authenticates the raw webhook body. The durable inbox deduplicates events, and the worker rechecks the current payment before release. A capture timeout is reconciled against the same intent. A new invoice or reweigh voids approval.
- A Metronome job uses one stable transaction ID, customer and timestamp across retries. Without sandbox configuration, usage is labeled simulated. A successful ingest acknowledges delivery only. A rated monthly invoice requires a configured contract and separate reconciliation.
- Use fictional data only. Keep credentials, ledger files and exported evidence private. This is a single-operator sandbox demo. It does not settle funds in live mode.
