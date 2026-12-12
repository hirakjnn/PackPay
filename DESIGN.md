# PackPay design contract

Build a working trade document. Page 30’s left-hand task and dark right-hand payment summary anchor every participant view. One order title, one primary action. Use familiar terms, readable amounts and quiet color. Avoid decoration over an amount or an instruction. The layout uses the CSS classes below and adapts automatically. Include /style.css and /mark.svg favicon. Use responsive viewport metadata.

~~~html
<header class="mast"><div class="wrap bar">
  <a class="brand" href="#buyer"><img src="/mark.svg" alt="" width="34" height="34">PackPay</a>
  <span class="descriptor">Export payments</span>
  <div class="tools"><span class="env">Local rehearsal · Simulated</span><button class="link">New rehearsal</button></div>
</div></header>
<main class="wrap">
  <div class="order">
    <div><div class="eyebrow">Purchase order &nbsp; / &nbsp; PO-1047</div>
      <h1>Cotton jersey</h1>
      <div class="route">Tiruppur, India <span aria-hidden="true">→</span> New York, US</div>
    </div>
    <div class="voyage" aria-hidden="true"></div>
    <dl class="identity"><div><dt>SKU</dt><dd>JER-220</dd></div><div><dt>Lot</dt><dd>LOT-9</dd></div><div><dt>Seal</dt><dd>SEAL-21</dd></div></dl>
  </div>
  <nav class="tabs" aria-label="Order views">
    <a href="#buyer" aria-current="page"><span>01</span>Buyer</a>
    <a href="#forwarder"><span>02</span>Forwarder</a>
    <a href="#exporter"><span>03</span>Exporter</a>
    <a href="#dispatch"><span>04</span>Dispatch</a>
    <a href="#verification">Verification</a><a href="#audit">Audit trail</a>
  </nav>
  <div class="layout">
    <div class="stack">
      <section class="panel">
        <div class="eyebrow">Buyer &nbsp; / &nbsp; New York</div>
        <h2>Review purchase terms</h2>
        <p class="lead">Confirm the terms before placing a temporary card hold.</p>
        <blockquote>“$10 per net kg …”<cite>PO-1047 · Pricing clause, page 1</cite></blockquote>
        <div class="metrics">
          <div><small>Target</small><strong>1,000 kg</strong></div>
          <div><small>Net range</small><strong>950–1,050 kg</strong></div>
          <div><small>Unit rate</small><strong>$10 / kg</strong></div>
        </div>
        <label class="check"><input type="checkbox">I accept …</label>
        <div class="actions"><button class="primary">Authorize up to $10,500</button><button class="link">Cancel order</button></div>
      </section>
      <section class="panel compact">
        <div class="row"><h3>Recent activity</h3><a href="#audit">View all →</a></div>
        <ul class="timeline"><li><time>12:20</time><div><strong>Terms confirmed</strong><p>…</p></div></li></ul>
      </section>
    </div>
    <aside class="stack">
      <section class="ledger">
        <div class="row"><h3>Payment summary</h3><span class="status">Pending</span></div>
        <div class="amount"><small>Authorization limit</small>$10,500 <span>USD</span></div>
        <dl class="pairs">
          <div><dt>Seller invoice</dt><dd>$10,400</dd></div>
          <div><dt>Verified amount</dt><dd>—</dd></div>
          <div><dt>Captured</dt><dd>$0</dd></div>
        </dl>
        <div class="row warehouse"><small>Warehouse</small><strong class="warn">On hold</strong></div>
        <div class="row fee"><span>Usage fee · Unbilled</span><strong>$0</strong></div>
        <a class="ledger-link" href="#verification">View payment records <span>→</span></a>
      </section>
      <section class="panel compact"><div class="row"><h3>Document review</h3><span class="eyebrow">Local rules</span></div><p>…</p></section>
    </aside>
  </div>
</main>
<footer class="wrap row"><span>PackPay &nbsp; / &nbsp; PO-1047</span><span>Local rehearsal · No funds moved</span></footer>
~~~

## Controls and state

- Keep header, order, and navigation in every view. The ship engraving in .voyage is provided by the stylesheet. .env.sandbox indicates sandbox configuration. Label simulation clearly even after rehearsal success. Reserve .ok status for verified facts.
- .layout has two columns. For the full-width audit trail or verifier use .stack instead. .panel is white paper with padding, .panel.compact has smaller padding, .stack spaces panels vertically, .row aligns two items at opposite edges, .actions wraps buttons. .lead follows the heading. .muted and .fine for supporting text. .eyebrow for the small category heading. .mono or code for fingerprints, IDs. .ok .warn .bad for text colors.
- Native buttons have quiet bordered style. .primary gives a dark green button, .link a text action, .danger a red action. Anchors with .button accept these styles too. Use disabled attribute on blocked actions and explain why. Confirm reset or cancellation in a native dialog with h2, p and .actions.
- .choices contains 2–3 plain button elements with strong and small children each, aria-pressed=true on the selection. E.g. 940 kg / Short shipment, Edited ticket / Invalid signature, 970 kg / Standard load. Use .metrics for the gross/tare/net preview. .fields lays out labels containing inputs or selects. .check is a checkbox label.
- .notice contains strong and plain text or p. Add .warn for discrepancy or hold, .bad for error, .ok for success. Use role=status or role=alert for action outcomes. .status can also take .warn .bad .ok. .pairs and .metrics can be used outside the ledger. The ledger changes to Captured and Unused authorization on payment success. Label resolution owner when held.
- Standard tables in .table-wrap scroll on narrow screens. .num aligns amounts, tr.total for a total row. Native details + summary for source excerpts, hashes and diagnostics. .timeline is best for 2–3 recent activities. Never force a long identifier onto one line.
- Balance .panel contents so buyer consent, the next action and payment summary are visible together. Keep original and revised invoices side by side, then explicitly approve the revision. Separate fee from the goods payment. Use a button with real URL for hosted Checkout. On mobile, the task comes before the ledger.
