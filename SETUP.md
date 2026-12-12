# Running PackPay on Windows

Use **Node.js 24.15 or later**. Everything except the Stripe CLI runs on Node's built-in modules. No package installation is needed. Use a single operator on a trusted local machine. Keep the server private.

## Rehearse locally

Double-click **Rehearsal.cmd** and leave the server window open. Use [member sign-in](http://localhost:4242/login) for the tracker or **Rehearsal-Operator.cmd** for the desk. Rehearsal uses simulated payments and disables outbound calls. **Agent-Demo.cmd** runs a separate offline demonstration from order creation through simulated calling, buyer confirmation, payment verification and pickup. Its temporary database is removed on exit.

## Member and operator access

1. In a private browser window, visit `/login` on the running server. Select **Create account** and choose a username and a password of at least ten characters. Each local registration gets a private organization. Accounts and orders are separate in rehearsal and sandbox.
2. Open [rehearsal order entry](http://localhost:4242/new) or [sandbox order entry](http://localhost:4243/new) to save a purchase or sales order. **My Orders** at `/orders` shows only your own submissions. Expand a row for history and separate payment and shipment totals. Older orders with no trusted creator ID stay off member lists.
3. In the regular browser, open the matching operator launcher. It signs in using a single-use link valid for two minutes. Run the launcher again if the link expires. Use **Order queue & buyer calls** to open the member's submission. **New order** on the desk creates an operator-owned order. Switching accounts in the same browser profile ends the previous session.

## Use real Stripe Checkout in test mode

1. Double-click **Sandbox.cmd** or run `npm.cmd start` from this directory. The launcher uses the [Stripe CLI](https://docs.stripe.com/cli/install) and a dedicated `packpay` profile. It is already installed on this computer.
2. If prompted, approve the Stripe browser sign-in for the intended test account. To renew it manually, run `stripe login --project-name packpay` and check with `stripe whoami --project-name packpay --format json`. The local connection runs independently from the Stripe plugin in ChatGPT.
3. The launcher starts [webhook forwarding](https://docs.stripe.com/cli/listen) to `/webhook` and supplies the signing secret in memory. Keep this window open. The listener and payment calls use the same sandbox profile. No separate key is required for the default flow.
4. Double-click **Operator.cmd** to open the desk. Confirm **sandbox** mode before accepting the purchase terms. In Stripe Checkout use [test card](https://docs.stripe.com/testing) `4242 4242 4242 4242`, a future expiry, any three-digit CVC and fictional US name, billing and delivery details. Use no real payment details.
5. For the original PO-1047 example, confirm a $10,500 hold. Submit WH-901 to see the short shipment, then an altered ticket and finally WH-902. The signed 970 kg reading requires removing $700 of packaging from draft A. Save and approve B. Request $9,700. Keep dispatch on hold until a matching verified success event arrives. Verify the payment in **Verification**. The remaining $800 was never collected.

Open **Agent.cmd** while the sandbox runs to watch the queue, payment, verified weight, invoice, Vapi, usage and handover status. It signs into the existing server and polls over local HTTP once per second. Press Ctrl+C to stop monitoring.

If the bank status and warehouse disagree, check the account, CLI listener and audit trail. Reconcile the original payment before any retry. A return URL or an unrelated CLI fixture cannot clear the shipment.

## Data and optional services

PackPay keeps SQLite ledgers and the simulator's signing key in `%LOCALAPPDATA%\PackPay`. Use `PACKPAY_HOME` for a different private directory. Keep backups outside the shared project. Stop the app before copying the entire directory.

For repeated use, a secret manager can inject environment variables. The sandbox launcher also reads a private `sandbox.env` file in that data directory. Store one setting per line. Keep the file out of OneDrive, source control, chat and logs.

- Follow [Vapi setup](VAPI.md) for credentials and authenticated callbacks. Stripe test mode still allows real Vapi calls. With buyer consent, enable one attempt on the next verified shortage within 24 hours. Cancel before dialing if needed. A keypad response requires a separate local approval link and a code valid for ten minutes. The buyer must open the link on the computer running PackPay.
- `STRIPE_SECRET_KEY` optionally switches payment calls to direct HTTPS using a restricted test key from the same account. Set `STRIPE_ACCOUNT_ID` to pin the expected account. The helper supplies `STRIPE_WEBHOOK_SECRET` from its listener. If managing your own listener, set all three for the same test account and run `node server.mjs` with `PACKPAY_MODE=sandbox`.
- Sandbox defaults to port 4243. Rehearsal and `node server.mjs` default to 4242. For a custom port, set the same `PORT` in the environment for the server and matching operator launcher. `APP_URL` defaults to localhost with the selected port. The server listens on loopback.
- Checkout enables Stripe Tax with inclusive prices and the component clothing items code for fabric. The test account uses a fictional New York head office. The New York test calculation returned `not_collecting` because the sandbox has no active tax registrations. [Stripe Tax setup](https://docs.stripe.com/tax/set-up) describes the remaining prerequisites. Reconcile taxes on the final captured amount separately before any pilot. The dashboard displays only original hold tax.
- For separate software billing, configure a [Metronome sandbox](https://docs.stripe.com/billing/how-metronome-works-with-stripe) with a mapped importer, a metric summing `properties.checks` for `shipment_checked`, a $2 per unit rate card and a monthly contract. Only then supply `METRONOME_SANDBOX_TOKEN` and `METRONOME_CUSTOMER_ID`. Use the software merchant’s test environment. Confirm the token's sandbox origin directly in Metronome. [Usage acceptance](https://docs.metronome.com/api-reference/usage/ingest-events) alone does not prove a rated invoice or payment. Check one unit on the draft invoice.

## Checks from the project folder

Run `npm.cmd test` for automated checks. Use `node scripts/agent-demo.mjs --fast` for a quick offline walkthrough.

`node verify.mjs` reads the latest sandbox shipment directly from SQLite in read-only mode and checks it against Stripe. It uses the `packpay` CLI profile by default or a test key in its own environment. It works independently of the browser session and server. Exit codes are 0 for verified, 2 for pending and 1 for review.

