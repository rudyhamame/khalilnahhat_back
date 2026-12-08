const {test}=require('node:test');
const assert=require('node:assert/strict');
const {paymentReceiptHtml}=require('./payment-receipt');
const {registerPayments}=require('./payments');
const payment=(id,kind,amount,extra={})=>({_id:id,kind,amountCents:amount,method:'etransfer',reference:'TRANSFER-'+id,paidAt:new Date('2026-11-30T15:00:00Z'),...extra});
const booking=()=>({externalId:'receipt-test',requestNumber:'ECHO-RECEIPT',userId:'owner',customerName:'Customer <script>',customerEmail:'client@example.test',event:{eventDate:'2099-06-20',venueName:'Venue & Hall'},items:[{serviceId:'svc-dj',quantity:1,unitPrice:1000}],taxPercent:13,depositAmount:300,payments:[payment('deposit','deposit',30000),payment('final','balance',83000),payment('void','balance',50000,{voided:true})]});
test('detailed receipts show current full-payment totals, ledger, event and escaped references',()=>{
 const request=booking(),html=paymentReceiptHtml(request,request.payments[0]);
 for(const text of ['ECHO-RECEIPT','Receipt ID','TRANSFER-final','Venue &amp; Hall','Payment history','Current booking totals','Paid in full','$1,130.00','Customer &lt;script&gt;'])assert.ok(html.includes(text),text);
 assert.match(html,/Remaining balance<\/dt><dd>\$0\.00/);assert.doesNotMatch(html,/TRANSFER-void|Customer <script>/);assert.equal((html.match(/<script>/g)||[]).length,1,'only the fixed print-fitting script is present');
 request.payments.push(payment('refund','refund',-10000));const refund=paymentReceiptHtml(request,request.payments.at(-1));assert.match(refund,/Refund receipt/);assert.match(refund,/Remaining balance<\/dt><dd>\$100\.00/);assert.doesNotMatch(refund,/Paid in full/);
});
test('receipt access remains owner/admin scoped, voided receipts are hidden and caching is disabled',async()=>{
 const routes={},request=booking();request.payments.id=id=>request.payments.find(p=>p._id===id);
 registerPayments({post(){},get(path,...handlers){routes[path]=handlers.at(-1);}},{requireAuth(){},requireAdmin(){},Model:{findOne:async()=>request},serialize:x=>x});
 const run=async(owner,id='final',admin=false)=>{const res={code:200,headers:{},status(n){this.code=n;return this;},json(value){this.body=value;return this;},set(k,v){this.headers[k]=v;return this;},type(){return this;},send(value){this.body=value;return this;}};await routes['/api/service-requests/:id/receipt/:paymentId']({params:{id:'receipt-test',paymentId:id},authUser:{_id:owner,isAdmin:admin}},res);return res;};
 assert.equal((await run('other')).code,404);assert.equal((await run('owner','void')).code,404);assert.equal((await run('admin','final',true)).code,200);
 const own=await run('owner');assert.equal(own.headers['Cache-Control'],'private, no-store');assert.match(own.body,/Paid in full/);
});

test('receipt prints event display names and custom titles instead of event IDs',()=>{
 const request=booking();request.order={event:{type:'wedding'}};
 assert.match(paymentReceiptHtml(request,request.payments[0]),/<h3>Event<\/h3><p>Wedding<\/p>/);
 request.order.event={type:'other',title:'Winter Celebration'};
 assert.match(paymentReceiptHtml(request,request.payments[0]),/<h3>Event<\/h3><p>Winter Celebration<\/p>/);
});
