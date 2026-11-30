const {test}=require('node:test'),assert=require('node:assert/strict');
const {registerQuoteLifecycle}=require('./quote-lifecycle'),journey=require('./booking-journey');
function fixture(record){const routes={},notified=[];let saves=0;record.save=async()=>{saves++;};registerQuoteLifecycle({post:(route,...handlers)=>routes[route]=handlers.at(-1),get(){},patch(){},put(){}},{requireAuth(){},requireAdmin(){},serialize:x=>x,Model:{findOne:async()=>record},notify:async(_record,event)=>{notified.push(event);return {sent:true};}});return {notified,get saves(){return saves;},async call(action,body={}){const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await routes['/api/service-requests/:id/'+action]({params:{id:'one'},authUser:{_id:'owner'},body},res);return res;}};}
const request=()=>({userId:'owner',status:journey.STATUS.ACCEPTED,quoteRevision:2,acceptedAt:new Date(),expiresAt:new Date('2099-01-01'),items:[{serviceId:'svc-dj',quantity:1,unitPrice:100}],depositAmount:20,payments:[]});
test('client can withdraw before a deposit, but reported, partial and confirmed deposits prevent withdrawal',async()=>{
 const unpaid=request(),before=fixture(unpaid);assert.equal(journey.describeRequest(unpaid).clientCancellable,true);assert.equal((await before.call('decline')).code,200);
 for(const patch of [{depositSentAt:new Date()},{payments:[{amountCents:1000,voided:false}]},{status:journey.STATUS.CONFIRMED,payments:[{amountCents:2000,voided:false}]}]){
  const record={...request(),...patch},original=record.status,f=fixture(record);
  assert.equal(journey.describeRequest(record).clientCancellable,false);assert.equal((await f.call('decline')).code,409);
  assert.equal(record.status,original);assert.equal(f.saves,0);assert.equal(f.notified.length,0);
 }
});
test('a deposit report cannot be bypassed by undoing acceptance or permanently deleting the booking',async()=>{
 const record={...request(),depositSentAt:new Date()},f=fixture(record);
 assert.equal((await f.call('client-step-back',{to:'quote',quoteRevision:2})).code,409);
 assert.equal((await f.call('client-delete',{confirmation:'DELETE'})).code,409);
 assert.ok(record.depositSentAt);assert.equal(record.status,journey.STATUS.ACCEPTED);assert.equal(f.saves,0);
});
