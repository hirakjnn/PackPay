# PackPay

A buyer agrees to the pricing rule before dispatch. The forwarder weighs the lot, the exporter approves a specific invoice revision, and the warehouse waits for payment evidence. PackPay combines the [CTO blueprint](PackPay_CTO_Blueprint.pdf) with a [private order tracker](PackPay_Tracker_Update.md). The operator processes one active shipment at a time.

## Start here

| Windows launcher | What it does |
| --- | --- |
| **Sandbox.cmd** | Starts the [Stripe sandbox](http://localhost:4243/login) with hosted Checkout and webhook forwarding. Use **Operator.cmd** once the server is running. |
| **Rehearsal.cmd** | Starts the [offline rehearsal](http://localhost:4242/login) with simulated payments and its own database. Use **Rehearsal-Operator.cmd** to open that desk. |
| **Agent.cmd** | Monitors the running sandbox over local HTTP and prints status changes. It leaves orders, calls and payments untouched. |
| **Agent-Demo.cmd** | Runs an isolated walkthrough with a temporary database, a mock Vapi call and simulated payments. |

At `/login`, create a member account or sign in. **My Orders** opens on **Purchase Orders**. Switch to **Sales Orders** or expand a row for its history. Use `/new` to submit an order to the operator queue. Each member sees only orders they created in their organization. Legacy records without a reliable creator stay private.

Open **Order queue & buyer calls** on the operator desk to activate a submission. Optional [Vapi calling](VAPI.md) requires buyer consent for one attempt on the next verified short weight within 24 hours. A configured Vapi account can make real calls even when Stripe is in test mode. See [Windows setup](SETUP.md) for credentials, local confirmation and the test card.

## Operator walkthrough for the original PO-1047

| View | Operator action | Expected result |
| --- | --- | --- |
| Buyer | Accept PO-1047. Complete hosted Checkout in sandbox mode. | $10,500 authorized, $0 collected. Never infer payment from the return page. |
| Forwarder | Sign WH-901, try an edited ticket, then sign WH-902. | 940 kg is too little. An edited signature fails. 1,040 kg gross less 70 kg packaging yields 970 kg net. |
| Exporter | Inspect invoice A, save B, approve B, then request capture. | The $10,400 draft includes $700 of packaging. The only eligible charge is $9,700. |
| Dispatch | Wait for the success event. Check the release ID and seal. | One clearance, $800 unused authorization, one $2 software check. Record handover separately. |
| Verification | Compare the linked session, payment, card charge, net weight and release. | The verifier only reads records. A pending result cannot initiate a payment. |
| Audit trail | Replay a simulated duplicate in rehearsal and download the history. | A new audit entry without another clearance or usage row. |

## What the evidence covers

PackPay created and expired an unpaid $10,500 Checkout Session on the connected account and processed its signed expiration webhook. A separate sandbox Visa PaymentIntent authorized $10,500 and captured $9,700. In [Operations](http://localhost:4243/desk#operations), select **Check directly with Stripe** to read that charge again. It cannot clear any warehouse shipment. To exercise the full path, enter the test card in a new hosted Checkout Session and follow the walkthrough above.

The earlier [Stripe sandbox readback](sandbox-check.json) is a dated, redacted record from a separate hosted test session. It cannot authorize the local order. Its creation request specified manual capture. At the last read the session was open and unpaid. The separate New York tax calculation returned `not_collecting`. The fictional US test merchant has no active tax registrations. This setup does not establish eligibility for an Indian exporter.

Run `npm.cmd test` for automated checks using isolated databases and simulated providers. Run `npm.cmd run test:browser` for the operator desk and `node scripts/tracker-browser.mjs` for My Orders on desktop and mobile. The browser checks use Playwright and Chromium installed locally or through gstack and write evidence to the ignored artifacts folder.

## Implementation boundaries

- Node serves the member tracker and the operator desk. SQLite maintains separate rehearsal and sandbox databases outside OneDrive. Each payment workflow transition writes a hash-linked snapshot. Release and usage are atomic. The audit chain detects accidental edits and has no external notarization.
- A local Naive Bayes model trained on example clauses classifies the weight basis. The invoice reviewer compares seeded invoice fields with signed weights, cites the pricing clause and explains differences. The server independently computes integer cents. The payment investigator reads a limited status summary. This demo does not parse arbitrary uploaded documents.
- The warehouse simulator signs locally with Ed25519. This checks integrity and order linkage. The operator controls all four roles and the scale simulator. A pilot needs individual authentication, independent key custody, calibrated scales and a physical handover procedure.
- Stripe sandbox requests use the test merchant directly. The signing secret authenticates the raw webhook body. The durable inbox deduplicates events, and the worker rechecks the current payment before release. A capture timeout is reconciled against the same intent. A new invoice or reweigh voids approval.
- A Metronome job uses one stable transaction ID, customer and timestamp across retries. Without sandbox configuration, usage is labeled simulated. A successful ingest acknowledges delivery only. A rated monthly invoice requires a configured contract and separate reconciliation.
- Use fictional data only. Keep credentials, ledger files and exported evidence private. This is a single-operator sandbox demo. It does not settle funds in live mode.
