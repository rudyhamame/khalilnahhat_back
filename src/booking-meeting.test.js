const {test}=require('node:test');
const assert=require('node:assert/strict');
const journey=require('./booking-journey');
const {registerQuoteLifecycle}=require('./quote-lifecycle');
const {windowKey}=require('./booking-availability');

function fixture(){
 const sr={externalId:'booking',userId:'client',status:journey.STATUS.PENDING,quoteRevision:3,payments:[],availabilityAcceptedAt:new Date('2026-01-01'),event:{eventDate:'2099-01-01'},save:async()=>{sr.saves=(sr.saves||0)+1;}};
 sr.availabilityWindow=windowKey(sr);
 const routes={},admin=()=>{},mails=[];
 registerQuoteLifecycle({post:(path,...handlers)=>{routes[path]={auth:handlers[0],run:handlers.at(-1)};}},{requireAuth:()=>{},requireAdmin:admin,Model:{findOne:async()=>sr},serialize:row=>({journey:journey.describeRequest(row)}),sendDecision:async(_row,stage)=>{mails.push(stage);return {sent:true};}});
 const route=routes['/api/service-requests/:id/meeting-completed'];
 const confirm=async(body={quoteRevision:sr.quoteRevision})=>{const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await route.run({params:{id:'booking'},authUser:{_id:'admin'},body},res);return res;};
 return {sr,route,admin,mails,confirm};
}
test('admin confirmation advances availability to waiting for quote and records the meeting milestone',async()=>{
 const f=fixture();assert.equal(f.route.auth,f.admin);assert.equal(journey.describeRequest(f.sr).canPublishQuote,false);
 const res=await f.confirm();assert.equal(res.code,200);assert.equal(res.body.item.journey.clientStatus,'meeting_completed');assert.equal(res.body.item.journey.clientNext,'wait_for_quote');assert.equal(res.body.item.journey.canPublishQuote,true);
 assert.equal(f.sr.meetingCompletedBy,'admin');assert.equal(f.sr.meetingCompletionHistory.length,1);assert.equal(f.sr.quoteRevision,4);assert.deepEqual(f.mails,['meeting_completed']);
 assert.equal((await f.confirm()).code,409);assert.equal(f.sr.saves,1);
});
test('missing availability, changed booking, stale revision and sent quotes cannot skip the meeting flow',async()=>{
 for(const patch of [{availabilityAcceptedAt:null},{modifiedAt:new Date('2026-02-01')},{status:journey.STATUS.QUOTED},{payments:[{amountCents:100}]}]){
  const f=fixture();Object.assign(f.sr,patch);assert.equal((await f.confirm()).code,409);assert.equal(f.sr.saves,undefined);
 }
 const f=fixture();assert.equal((await f.confirm({quoteRevision:2})).code,409);assert.equal((await f.confirm({})).code,400);
});
test('reconfirming availability or changing the booking invalidates an earlier meeting completion',()=>{
 const f=fixture();f.sr.meetingCompletedAt=new Date('2026-01-02');assert.equal(journey.describeRequest(f.sr).clientStatus,'meeting_completed');
 f.sr.availabilityAcceptedAt=new Date('2026-01-03');assert.equal(journey.describeRequest(f.sr).clientStatus,'available');assert.equal(journey.describeRequest(f.sr).canPublishQuote,false);
 f.sr.modifiedAt=new Date('2026-01-04');assert.equal(journey.describeRequest(f.sr).clientStatus,'requested');
});
