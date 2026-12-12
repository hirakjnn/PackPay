// Advisory only. Tiny multinomial Naive Bayes model trained on fictional
// trade clauses. No credentials, network, ledger writes or payment functions.
const samples = {
  net: [
    'charge by net weight only', 'net kilograms excluding pallets',
    'exclude packing material and packaging', 'fabric only without packaging',
    'net of tare', 'net fabric weight', 'deduct packaging before billing',
    'goods less carton weight', 'tare excluded', 'bill by unpacked mass'
  ],
  gross: [
    'charge by gross weight', 'packed weight including pallets',
    'gross kilograms including packaging', 'cartons included',
    'tare included in gross', 'packed mass', 'gross shipping weight',
    'include packing material and packaging', 'goods plus carton weight', 'as weighed on scale'
  ]
}
const words = text => text.toLowerCase().match(/[a-z]+/g) || []
const vocab = new Set(words(Object.values(samples).flat().join(' ')))
const models = Object.entries(samples).map(([label, texts]) => {
  const tokens = words(texts.join(' '))
  const logp = new Map([...vocab].map(w => [w,Math.log((1+tokens.filter(t=>w===t).length)/(vocab.size+tokens.length))]))
  return {label, logp}
})

export function basis(text) {
  const tokens = words(text)
  const [net,gross] = models.map(m=>tokens.reduce((sum,t)=>sum+(m.logp.get(t) ?? 0),0))
  if (Math.abs(net-gross)<0.8 || (tokens.includes('gross') && tokens.includes('net'))) return 'uncertain'
  return net > gross ? 'net' : 'gross'
}
const kg = grams => (grams/1000).toLocaleString('en-US',{maximumFractionDigits:3})+' kg'
const usd = cents => (cents/100).toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:0,maximumFractionDigits:2})

export function review({order, payment:p,exception,release,instruction}) {
  const {terms, invoice:i, ticket:t} = order
  const predicted = basis(terms.clause)
  const source = 'Invoice '+i.revision+' · page 1 · '+order.sku+' · '+kg(i.grams)+' × '+usd(i.rateCents)+' per kg = '+usd(i.totalCents)
  const contract = predicted===terms.basis ? 'The clause prices net fabric weight. Deduct packaging and check the range of '+kg(terms.minG)+' to '+kg(terms.maxG)+'.' : 'Unclear weight basis. Request buyer review.'
  let finding = 'WAITING', invoice='A signed scale ticket is needed to compare this invoice.'
  if (t && !t.verified) {
    finding='UNTRUSTED'
    invoice='The latest reading cannot support an invoice. Ask the forwarder to inspect the seal and submit a fresh signed ticket.'
  } else if (t && predicted==='net') {
    const delta = i.totalCents - t.netG*terms.rateCents/1000
    if (t.netG < terms.minG || t.netG > terms.maxG) {
      finding='OUTSIDE_TERMS'
      invoice=kg(t.netG)+' lies outside the buyer’s range. Reweigh or request new terms.'
    } else if (i.grams===t.grossG && t.tareG>0) {
      finding='PACKAGING_INCLUDED'
      invoice='Invoice '+i.revision+' bills the full '+kg(t.grossG)+' on '+t.ticket+'. Excluding '+kg(t.tareG)+' of packaging reduces the draft by '+usd(delta)+' to '+usd(i.totalCents-delta)+'.'
    } else if (delta || i.grams!==t.netG) {
      finding='QUANTITY_MISMATCH'
      invoice='The draft differs from '+t.ticket+' by '+kg(Math.abs(i.grams-t.netG))+'. Review a '+usd(Math.abs(delta))+' '+(delta>0?'decrease':'increase')+'.'
    } else {
      finding='MATCH'
      invoice='Invoice '+i.revision+' agrees with '+kg(t.netG)+' net on '+t.ticket+'.'
    }
  }
  const payment = exception ? 'Finance review required. '+exception+'. The cause is unknown. Keep pickup on hold.' :
    release ? 'The matching success event is recorded. Verify the linked charge independently.' :
    instruction ? 'Wait for the signed success event. Recheck this payment before retrying.' :
    p.status==='requires_capture' ? p.captureBefore <= Date.now()/1000+900 ? 'The authorization is too close to expiry. Request a fresh hold.' : 'The card is authorized. No funds collected.' :
    p.status==='open' ? 'Complete Checkout and wait for authorization.' : 'The buyer needs to authorize this order.'
  return {model:'Local Naive Bayes', clause:terms.clause,source,contract,invoice,finding,payment}
}
