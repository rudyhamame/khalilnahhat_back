const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {registerBookingNegotiation}=require('../src/booking-negotiation');
const {registerQuoteLifecycle}=require('../src/quote-lifecycle');
const {registerMeetings}=require('../src/meetings');
const {ServiceRequest}=require('../src/models');
const catalog={items:[{serviceId:'svc-dj',name:'DJ service',category:'service',minQuantity:1},{serviceId:'speaker',name:'Speaker',category:'sound',minQuantity:2}],equipment:[{slug:'speaker',name:'Speaker',isActive:true,minQuantity:2}]};
const lines=[{serviceId:'speaker',quantity:2,unitPrice:45.50}];
async function fixture(t){
 const sr={externalId:'r1',userId:'client',status:'quoted',quoteRevision:2,negotiationRevision:0,quotedAt:new Date(),expiresAt:new Date(Date.now()+86400000),items:[{serviceId:'svc-dj',name:'DJ service',category:'service',quantity:1,unitPrice:100}],save:async()=>{}};
 let slotAvailable=false;
 const Model={findOne:async query=>query.externalId===sr.externalId&&(!query.userId||query.userId===sr.userId)&&(!query.status||query.status.$in.includes(sr.status))?sr:null};
 const app=express();app.use(express.json());
 const auth=(req,res,next)=>{if(!req.headers.authorization)return res.sendStatus(401);req.authUser={_id:req.headers.authorization,isAdmin:req.headers.authorization==='admin'};next();};
 const admin=(req,res,next)=>auth(req,res,()=>req.authUser.isAdmin?next():res.sendStatus(403));
 const serialize=value=>JSON.parse(JSON.stringify(value));let emails=0;
 registerBookingNegotiation(app,{requireAuth:auth,Model,serialize,loadCatalog:async()=>catalog});
 registerQuoteLifecycle(app,{requireAuth:auth,requireAdmin:admin,Model,serialize,sendDecision:async()=>{emails++;return {sent:true};},notify:async (_sr,id)=>{if(id==='booking-withdrawn')emails++;return {sent:true};}});
 registerMeetings(app,{requireAuth:auth,requireAdmin:admin,BookingModel:Model,MeetingModel:{init:async()=>{},findById:async()=>slotAvailable?{mode:'phone'}:null},sendMail:async()=>{},reserveSlot:async(id,user,topic,details)=>({id,start:new Date(Date.now()+86400000),durationMin:30,mode:'phone',topic,...details})});
 app.use((err,req,res,next)=>res.status(500).json({message:err.message}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const post=async(action,body,user='client')=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/${action}`,{method:'POST',headers:{'Content-Type':'application/json',...(user?{Authorization:user}:{})},body:JSON.stringify(body)});return {status:response.status,body:await response.json().catch(()=>null)};};
 const offer=(overrides={})=>post('service-requests/r1/negotiation',{items:lines,quoteRevision:2,negotiationRevision:sr.negotiationRevision,message:'Drop DJ and add speakers',...overrides});
 return {sr,post,offer,set slotAvailable(value){slotAvailable=value;},get emails(){return emails;}};
}
test('all retired price-negotiation endpoints reject writes without changing the quote',async t=>{
 const f=await fixture(t),before=JSON.stringify(f.sr);
 for(const action of ['negotiation','negotiation/reply','negotiation/modify','negotiation/accept','negotiation/edit','negotiation/refuse','request-changes']){
  const result=await f.post('service-requests/r1/'+action,{items:lines,message:'Change prices'});
  assert.equal(result.status,410,action);assert.equal(result.body.code,'NEGOTIATION_REMOVED');
 }
 assert.equal(JSON.stringify(f.sr),before);
 assert.equal((await f.post('service-requests/r1/negotiation',{},null)).status,401);
 assert.equal((await f.post('service-requests/r1/decline-offer',{},'other')).status,404);
 assert.equal((await f.post('service-requests/r1/decline-offer',{})).status,200);assert.ok(f.sr.offerDeclinedAt);
 assert.equal((await f.post('service-requests/r1/accept',{quoteRevision:2})).status,200,'official quote acceptance remains available');
});
test('service request writes use optimistic concurrency to prevent overwriting another decision',()=>assert.equal(ServiceRequest.schema.options.optimisticConcurrency,true));

test('accepted booking schedules its selected call type and contact details',async t=>{const f=await fixture(t);await f.post('service-requests/r1/accept',{quoteRevision:2});f.slotAvailable=true;const result=await f.post('meetings/slot/book',{bookingRequestId:'r1',callMethod:'phone',contactPhone:'4165551234'});assert.equal(result.status,201);assert.equal(result.body.item.bookingRequestId,'r1');assert.equal(result.body.item.callMethod,'phone');assert.equal(result.body.item.contactPhone,'4165551234');});
test('accepted quotes keep meeting access after the former deadline; mismatched call methods are rejected',async t=>{const f=await fixture(t);f.sr.status='accepted';f.slotAvailable=true;f.sr.expiresAt=new Date(0);assert.equal((await f.post('meetings/slot/book',{bookingRequestId:'r1',callMethod:'phone',contactPhone:'4165551234'})).status,201);f.sr.expiresAt=new Date(Date.now()+86400000);assert.equal((await f.post('meetings/slot/book',{bookingRequestId:'r1',callMethod:'whatsapp-video',contactPhone:'4165551234'})).status,400);});

test('call slots require an owned active booking ID',async t=>{const f=await fixture(t);f.slotAvailable=true;assert.equal((await f.post('meetings/slot/book',{callMethod:'phone',contactPhone:'4165551234'})).status,409);});

 test('unavailable requests can optionally discuss availability without accepting a quote',async t=>{
 const f=await fixture(t);f.sr.status='pending';f.sr.availabilityUnavailableAt=new Date();f.sr.availabilityReason='Already booked';f.slotAvailable=true;
 const body={bookingRequestId:'r1',purpose:'availability',callMethod:'phone',contactPhone:'4165551234'};
 assert.equal((await f.post('meetings/slot/book',body,'other')).status,409);
 assert.equal((await f.post('meetings/slot/book',{...body,purpose:'planning'})).status,201); // any active owned request can schedule a meeting
 const result=await f.post('meetings/slot/book',body);assert.equal(result.status,201);assert.equal(result.body.item.meetingPurpose,'availability');assert.equal(f.sr.status,'pending');
 f.sr.availabilityUnavailableAt=null;assert.equal((await f.post('meetings/slot/book',body)).status,409);
 f.sr.availabilityUnavailableAt=new Date();f.sr.payments=[{amountCents:10000,voided:false}];assert.equal((await f.post('meetings/slot/book',body)).status,409);
 });
