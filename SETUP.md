# Running PackPay on Windows

Use **Node.js 24.15 or later**. Everything except the Stripe CLI runs on Node's built-in modules. No package installation is needed. Use a single operator on a trusted local machine. Keep the server private.

## Rehearse locally

Double-click **Rehearsal.cmd**, then open [PackPay](http://localhost:4242). The rehearsal uses fictional records and simulated payment events. It works offline. The sandbox launcher uses a separate port so both windows can stay open.

## Use real Stripe Checkout in test mode

1. Double-click **Sandbox.cmd** or run `npm.cmd start` from this directory. The launcher uses the [Stripe CLI](https://docs.stripe.com/cli/install) and a dedicated `packpay` profile. It is already installed on this computer.
2. If prompted, approve the Stripe browser sign-in for the intended test account. To renew it manually, run `stripe login --project-name packpay` and check with `stripe whoami --project-name packpay --format json`. The local connection runs independently from the Stripe plugin in ChatGPT.
3. The launcher starts [webhook forwarding](https://docs.stripe.com/cli/listen) to `/webhook` and supplies the signing secret in memory. Keep this window open. The listener and payment calls use the same sandbox profile. No separate key is required for the default flow.
4. Open [PackPay sandbox](http://localhost:4243). Confirm **sandbox** mode before accepting the purchase terms. In Stripe Checkout use [test card](https://docs.stripe.com/testing) `4242 4242 4242 4242`, a future expiry, any three-digit CVC and fictional US name, billing and delivery details. Use no real payment details.
5. Confirm a $10,500 hold. Submit WH-901 to see the short shipment, then an altered ticket and finally WH-902. The signed 970 kg reading requires removing $700 of packaging from draft A. Save and approve B. Request $9,700. Keep dispatch on hold until a matching verified success event arrives. Verify the payment in **Verification**. The remaining $800 was never collected.

If the bank status and warehouse disagree, check the account, CLI listener and audit trail. Reconcile the original payment before any retry. A return URL or an unrelated CLI fixture cannot clear the shipment.

## Data and optional services

PackPay keeps SQLite ledgers and the simulator's signing key in `%LOCALAPPDATA%\PackPay`. Use `PACKPAY_HOME` for a different private directory. Keep backups outside the shared project. Stop the app before copying the entire directory.

For repeated use, a secret manager can inject environment variables. The local fallback is a private `sandbox.env` file in that data directory. Store one setting per line, such as `PORT=4242`. Keep the file out of OneDrive, source control, chat and logs.

- `STRIPE_SECRET_KEY` optionally switches payment calls to direct HTTPS using a restricted test key from the same account. Set `STRIPE_ACCOUNT_ID` to pin the expected account. The helper supplies `STRIPE_WEBHOOK_SECRET` from its listener. If managing your own listener, set all three for the same test account and run `node server.mjs` with `PACKPAY_MODE=sandbox`.
- The sandbox launcher defaults to port 4243. The server run directly defaults to 4242. If setting PORT, use an available port. APP_URL defaults to http://localhost with the selected port. The host is loopback only.
- Checkout enables Stripe Tax with inclusive prices and the component clothing items code for fabric. The test account uses a fictional New York head office. The New York test calculation returned `not_collecting` because the sandbox has no active tax registrations. [Stripe Tax setup](https://docs.stripe.com/tax/set-up) describes the remaining prerequisites. Reconcile taxes on the final captured amount separately before any pilot. The dashboard displays only original hold tax.
- For separate software billing, configure a [Metronome sandbox](https://docs.stripe.com/billing/how-metronome-works-with-stripe) with a mapped importer, a metric summing `properties.checks` for `shipment_checked`, a $2 per unit rate card and a monthly contract. Only then supply `METRONOME_SANDBOX_TOKEN` and `METRONOME_CUSTOMER_ID`. Use the software merchant’s test environment. Confirm the token's sandbox origin directly in Metronome. [Usage acceptance](https://docs.metronome.com/api-reference/usage/ingest-events) alone does not prove a rated invoice or payment. Check one unit on the draft invoice.

## Checks from the project folder

Run `npm.cmd test` for local automated checks. Use `node verify.mjs` for the separate payment check with credentials available in its own environment. The checker uses the PackPay CLI profile by default.

