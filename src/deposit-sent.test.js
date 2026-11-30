const {test}=require('node:test');
const assert=require('node:assert/strict');
const {registerQuoteLifecycle}=require('./quote-lifecycle');
const journey=require('./booking-journey');
const {archiveQuote,clearQuote}=require('./fresh-booking-quote');
const routes={};let booking,notices=[],saves=0;
registerQuoteLifecycle({post:(path,...handlers)=>routes[path]=handlers.at(-1),get(){},put(){},patch(){}},{requireAuth:()=>{},requireAdmin:()=>{},serialize:x=>x,Model:{findOne:async()=>booking},notify:async(_,id)=>notices.push(id)});
const fresh=()=>({externalId:'b1',userId:'client',status:journey.STATUS.ACCEPTED,acceptedAt:new Date(),quoteRevision:2,quotedAt:new Date(),items:[{serviceId:'svc-dj',quantity:1,unitPrice:1000}],depositAmount:200,payments:[],save:async()=>{saves++;}});
async function call(body={quoteRevision:2,confirmation:'DEPOSIT_SENT'},owner='client'){
 const res={code:200,status(n){this.code=n;return this;},json(data){this.data=data;return this;}};
 await routes['/api/service-requests/:id/deposit-sent']({params:{id:'b1'},authUser:{_id:owner},body},res);return res;
}
test('client reports a deposit once; only the admin later records receipt',async()=>{
 booking=fresh();saves=0;notices=[];
 assert.equal((await call()).code,200);assert.ok(booking.depositSentAt);assert.equal(saves,1);
 assert.deepEqual(notices,['booking-deposit-sent-admin']);assert.deepEqual(booking.payments,[]);assert.equal(booking.status,journey.STATUS.ACCEPTED);
 const stage=journey.describeRequest(booking);assert.equal(stage.clientStatus,'deposit_sent');assert.equal(stage.clientNext,'wait_for_deposit_recording');assert.equal(stage.isBooked,false);assert.equal(stage.canRecordDeposit,true);
 assert.equal((await call()).code,200);assert.equal(saves,1);assert.equal(notices.length,1);
 booking.payments=[{amountCents:20000,voided:false,paidAt:new Date()}];assert.equal(journey.describeRequest(booking).clientStatus,'deposit_paid');assert.equal((await call()).code,409);
});
test('deposit report checks ownership, quote revision, confirmation, acceptance and expiry',async()=>{
 booking=fresh();assert.equal((await call(undefined,'other')).code,404);
 assert.equal((await call({quoteRevision:2})).code,400);assert.equal((await call({quoteRevision:1,confirmation:'DEPOSIT_SENT'})).code,409);
 assert.equal((await call({quoteRevision:2,confirmation:'DEPOSIT_SENT',amountCents:99999})).code,400);
 for(const status of [journey.STATUS.PENDING,journey.STATUS.QUOTED,journey.STATUS.CANCELLED]){booking={...fresh(),status};assert.equal((await call()).code,409);}
 booking={...fresh(),depositAmount:0};assert.equal((await call()).code,409);
 booking={...fresh(),expiresAt:new Date(Date.now()-1000)};assert.equal((await call()).code,200);
 booking={...fresh(),save:async()=>{throw Object.assign(Error('changed'),{name:'VersionError'});}};assert.equal((await call()).code,409);
});
test('new modification clears the current deposit report while preserving quote history',()=>{
 booking={...fresh(),depositSentAt:new Date()};archiveQuote(booking);clearQuote(booking);
 assert.equal(booking.depositSentAt,null);assert.ok(booking.quoteHistory[0].depositSentAt);
});
