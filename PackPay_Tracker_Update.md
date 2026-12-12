# PackPay · Update the existing US order tracker

**Task for the coding agent** — Modify the existing PackPay application in place. The previous MVP and phone call flow are already built. Make the US user's interface a private, read-only **My Orders** screen.

## Keep the working flows intact

Before editing, locate the current US landing page, signed-in identity, order queries and saved call outcomes. Follow the existing order lifecycle through approval, payment verification and fulfillment. Reuse those records and services.

- Preserve order creation, voice calls, keypad responses, OTP approval, Stripe Checkout, capture, webhook handling and warehouse verification wherever they currently run.
- Remove unrelated controls from the US tracking page only. Preserve separate approval links and other roles' workflows.
- Do not replace the app, introduce a second calling service, change payment rules or reset existing orders. Keep the current design system.

## 1. Change the US landing page

After sign-in, show **My Orders** with exactly two tabs. Open **Purchase Orders** by default.

| Tab | Include | Exclude |
| --- | --- | --- |
| Purchase Orders | Purchase orders this user created with suppliers | Orders created by colleagues or other organizations |
| Sales Orders | Sales orders this user created for customers | A supplier's sales order linked to the user's purchase order |

Show recently updated orders first. A compact row shows the order number, counterparty, quantity, amount with currency, status and last update. Tapping the row expands its history in place. Show the ordered, ready, shipped and remaining quantities separately when available. Show authorized and collected amounts separately.

Keep the header and two tabs visible on mobile. If a tab is empty, say “You haven’t created any sales orders yet” or use the purchase equivalent. Do not fill it with sample orders.

Remove dashboards, KPI cards, chat, call buttons, order forms, OTP inputs, payment controls and warehouse actions from this view.

## 2. Enforce personal ownership on the server

Use the active organization and user ID from the authenticated session. Every order query must match both the organization and the original creator. A user who received a call, approved an invoice or last edited an order does not become its creator.

Apply the same check to lists, direct links, history, counts, attachments and live updates. Fetch linked activity through the authorized parent order. Return the same unavailable response for missing and inaccessible orders. Clear cached results when the account changes.

If older records have no reliable creator ID, map them from trusted creation history. Keep unresolved records private. Never default ownership to whoever is signed in.

## 3. Show the results of the existing call flow

Read the latest saved outcome for the current order revision. Use the existing event names and refresh mechanism. If a needed status is missing, expose it through the existing read API. Opening, expanding or refreshing an order must never initiate a call, OTP, capture or release.

| Existing event | What the US user sees |
| --- | --- |
| No answer or decision pending | “Waiting for buyer confirmation.” |
| Buyer selects a resolution by phone | “Response received. Confirmation pending.” |
| Final quantity approved | “Revised quantity confirmed.” Show the approved quantity and amount. |
| Partial shipment approved | “Partial shipment approved.” Show the quantity ready now and the balance due later. |
| Reweigh requested | “On hold. Waiting for a new weight ticket.” |
| Vendor approval recorded | “Vendor approved. Payment verification pending.” |
| Seller backend verifies capture | Show the confirmed amount. Keep shipment status independent. |
| Carrier confirms pickup or delivery | Update shipment history using the reported quantity and time. |

Never infer approval from a completed call, payment from an OTP, or dispatch from a payment. Ignore duplicate events and prevent stale callbacks from overwriting a newer decision. Keep codes, phone numbers, recordings and raw provider responses out of the tracker.

## 4. Updated flow

```mermaid
flowchart TD
    A["Signed-in US user"] --> B["My Orders"]
    B --> C["Purchase Orders"]
    B --> D["Sales Orders"]
    C --> E["Read orders by type"]
    D --> E
    E --> F{"Organization and creator match?"}
    F -->|Yes| G["Show order and timeline"]
    F -->|No| H["Keep record private"]
    I["Existing calls and approvals"] --> K["Saved order updates"]
    J["Verified payment and shipment events"] --> K
    K -->|Refresh| E
```

## 5. Check the change before handing it back

Use fixtures and mocked provider events. Do not place new calls or create Stripe transactions for these UI tests.

- [ ] Sign in as Alex. Alex's purchase and sales orders appear in their respective tabs. A colleague's order is inaccessible even by direct URL.
- [ ] Link a supplier's sales order to Alex's purchase order. Alex sees relevant fulfillment updates without gaining access to the supplier's sales order.
- [ ] For an example order of 1,000 kg, mark 970 kg ready. Show 30 kg awaiting a decision. After the buyer confirms a partial shipment, show 30 kg due later. Keep shipped quantity unchanged until pickup is confirmed.
- [ ] Replay a call callback, then a payment event. The timeline contains one entry for each event. No new outgoing request is triggered by viewing the order.
- [ ] Switch accounts and verify that the prior user's orders disappear immediately.
- [ ] Confirm that the original call, approval and Stripe tests still pass. Check both tabs and expanded history at phone width.

Return a short summary of the changed files, test results and any missing creator or event data. Keep all example quantities and IDs out of application logic.
