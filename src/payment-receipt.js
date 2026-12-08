const {quoteTotals}=require('./quote-lifecycle');
const {optionName}=require('./eventOrderCore.mjs');
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const method=value=>({etransfer:'E-transfer',cheque:'Cheque',bank_transfer:'Bank transfer',other:'Other'})[value]||value||'—';
const kind=value=>({deposit:'Deposit',balance:'Balance payment',refund:'Refund'})[value]||value||'Payment';
function paymentReceiptHtml(request,payment){
 const totals=quoteTotals({...request,depositAmount:request.depositAmount??request.deposit}),entries=(request.payments||[]).filter(row=>!row.voided),received=entries.reduce((sum,row)=>sum+(Number(row.amountCents)||0),0),balance=Math.max(0,Math.round(totals.total*100)-received);
 const money=cents=>new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'}).format(cents/100);
 const date=value=>{const d=new Date(value);return value&&Number.isFinite(+d)?new Intl.DateTimeFormat('en-CA',{dateStyle:'long',timeStyle:'short',timeZone:'America/Toronto'}).format(d):'—';};
 const event=request.order?.event||{},legacy=request.event||{},venue=event.venue||{},customer=request.order?.customer||{},code=request.requestNumber||request.externalId,receiptId=String(payment._id||payment.id||''),refund=payment.kind==='refund';
 const eventType=event.type||legacy.eventType,eventLabel=event.title||event.name||legacy.eventName||optionName('event.type',eventType)||'Event';
 const row=(label,value)=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${refund?'Refund receipt':'Payment receipt'} ${esc(code)}</title><style>
 @page{size:Letter portrait;margin:.5in}
 *{box-sizing:border-box}body{max-width:780px;margin:24px auto;padding:0 20px;color:#202123;font:12px/1.4 Arial,sans-serif}
 header{border-bottom:2px solid #202123;padding-bottom:10px;margin-bottom:12px}h1{font-size:23px;margin:0}h2{font-size:16px;margin:12px 0 7px}h3{font-size:14px;margin:8px 0 6px}p{margin:5px 0;color:#555;overflow-wrap:anywhere}
 dl{margin:0}dl>div{display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid #ddd;break-inside:avoid}dt{color:#555}dd{margin:0;text-align:right;overflow-wrap:anywhere;max-width:65%}
 .amount{padding:10px 12px;background:#f4f4f5;margin:12px 0}.amount strong{display:block;font-size:26px}.grid,.financial-grid{display:grid;grid-template-columns:1fr 1fr;gap:22px}.financial-grid{margin-bottom:12px}.financial-grid h2{margin-top:0}.totals-note{font-size:10px}
 table{width:100%;border-collapse:collapse;font-size:11px;table-layout:fixed}th,td{text-align:left;padding:6px 5px;border-bottom:1px solid #ddd;overflow-wrap:anywhere;vertical-align:top}th{background:#f4f4f5}th:last-child,td:last-child{text-align:right}thead{display:table-header-group}tr{break-inside:avoid}.foot{margin-top:10px;border-top:1px solid #aaa;padding-top:7px;font-size:10px}
 @media screen and (max-width:540px){.grid,.financial-grid{grid-template-columns:1fr}body{margin:16px auto;padding:0 14px}}
 @media print{
  html,body{width:7.5in;max-width:none;margin:0;padding:0;font-size:11px;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .receipt-sheet{position:relative;width:7.5in;height:9.95in;break-inside:avoid;page-break-inside:avoid}
  .receipt-content{width:auto;zoom:var(--receipt-scale,1)}
  header{padding-bottom:8px;margin-bottom:9px}h1{font-size:21px}h2{font-size:14px;margin:9px 0 6px}h3{font-size:12px;margin:6px 0 4px}p{margin:4px 0}
  .grid,.financial-grid{grid-template-columns:1fr 1fr;gap:20px}.financial-grid{margin-bottom:8px}dl>div{padding:3px 0}.amount{margin:9px 0;padding:8px 10px}.amount strong{font-size:24px}table{font-size:10px}th,td{padding:5px 4px}.foot{margin-top:8px;padding-top:6px}
 }

 </style></head><body><main class="receipt-sheet"><div class="receipt-content"><header><h1>Echo Event Entertainment</h1><p>DJ Khalil Nahhat</p><h2>${refund?'Refund receipt':'Payment receipt'}</h2><p>Booking ${esc(code)}</p></header>
 <div class="grid"><section><h3>Customer</h3><p>${esc(request.customerName||[customer.firstName,customer.lastName].filter(Boolean).join(' '))}</p><p>${esc(request.customerEmail||customer.email)}</p></section><section><h3>Event</h3><p>${esc(eventLabel)}</p><p>${esc(event.date||legacy.eventDate)}${event.startTime||legacy.startTime?` · ${esc(event.startTime||legacy.startTime)}${event.endTime||legacy.endTime?` – ${esc(event.endTime||legacy.endTime)}`:''} (Toronto time)`:''}</p><p>${esc([venue.name||legacy.venueName,venue.address||legacy.venueAddress,venue.city||legacy.city].filter(Boolean).join(', '))}</p></section></div>
 <section class="amount"><span>${refund?'Amount refunded':'Payment received'} · CAD</span><strong>${esc(money(Math.abs(payment.amountCents)))}</strong></section>
 <div class="financial-grid"><section><h2>Payment details</h2><dl>${row('Receipt ID',receiptId)}${row('Payment type',kind(payment.kind))}${row('Payment date (Toronto)',date(payment.paidAt))}${row('Payment method',method(payment.method))}${row('Transaction reference',payment.reference||'Not provided')}</dl></section>
 <section><h2>Current booking totals</h2><p class="totals-note">These totals include all currently recorded payments and refunds. Voided entries are excluded.</p><dl>${row('Subtotal',money(Math.round(totals.subtotal*100)))}${totals.discount?row('Discount',money(Math.round(totals.discount*100))):''}${row(`Tax (${totals.taxPercent}%)`,money(Math.round(totals.tax*100)))}${row('Booking total',money(Math.round(totals.total*100)))}${row('Required deposit',money(Math.round(totals.deposit*100)))}${row('Payments received (net of refunds)',money(received))}${row('Remaining balance',money(balance))}</dl></section></div>
 <h2>Payment history</h2><table><thead><tr><th>Date (Toronto)</th><th>Payment / receipt ID</th><th>Method / reference</th><th>Amount (CAD)</th></tr></thead><tbody>${entries.map(row=>`<tr><td>${esc(date(row.paidAt))}</td><td>${esc(kind(row.kind))}<br>${esc(String(row._id||row.id||''))}</td><td>${esc(method(row.method))}${row.reference?`<br>${esc(row.reference)}`:''}</td><td>${esc(money(row.amountCents))}</td></tr>`).join('')}</tbody></table>
 <p class="foot">${balance===0?'Paid in full. No further payment is due.':'Keep this receipt for your records. The remaining balance follows your agreed payment schedule.'} All amounts are in Canadian dollars (CAD).</p></div></main><script>
 // Preserve every ledger entry and shrink only when the printed receipt exceeds one Letter sheet.
 (()=>{const fit=()=>{const sheet=document.querySelector('.receipt-sheet'),content=document.querySelector('.receipt-content');if(!matchMedia('print').matches)return;content.style.setProperty('--receipt-scale','1');const scale=Math.min(1,(sheet.clientHeight-2)/Math.max(content.scrollHeight,content.getBoundingClientRect().height));content.style.setProperty('--receipt-scale',String(scale));};window.addEventListener('beforeprint',fit);matchMedia('print').addEventListener('change',event=>{if(event.matches)fit();});})();
 </script></body></html>`;
}
module.exports={paymentReceiptHtml};
