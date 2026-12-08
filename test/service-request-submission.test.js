const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { registerServiceRequestSubmission } = require('../src/service-request-submission');

const id='60b34139-905f-4493-88e9-952f82459e76';
const payload=()=>({clientSubmissionId:id,event:{eventType:'wedding',eventDate:'2099-10-12',phone:'4165550100'},items:[{serviceId:'svc-dj',name:'DJ',category:'service',quantity:1}]});

async function fixture(t,options={}) {
 const saved=[];const counters={receipt:0,notify:0,reserve:0,release:0,codeAttempts:0};
 const app=express();app.use(express.json());
 registerServiceRequestSubmission(app,{
  requireAuth:(req,res,next)=>{if(!req.headers.authorization)return res.status(401).json({message:'Sign in.'});req.authUser={_id:req.headers.authorization,firstName:'Test',lastName:'Client',username:'test',email:'test@example.invalid',phoneNumber:'4165550100',phoneContact:'call'};next();},
  ServiceRequest:{
   init:async()=>{if(options.failIndex)throw new Error('Index creation failed');},
   findOne:query=>({select:async()=>saved.find(item=>item.userId===query.userId&&item.clientSubmissionId===query.clientSubmissionId)}),
   create:async data=>{
    counters.codeAttempts++;
    if(counters.codeAttempts<=(options.codeCollisions||0))throw Object.assign(new Error('Code collision'),{code:11000,keyPattern:{confirmationCode:1}});
    if(options.failSave)throw new Error('Database unavailable');
    if(saved.some(item=>item.userId===data.userId&&item.clientSubmissionId===data.clientSubmissionId))throw Object.assign(new Error('Duplicate'),{code:11000,keyPattern:{clientSubmissionId:1}});
    saved.push({...data});return saved.at(-1);
   },
  },Equipment:{find:async()=>options.catalog||[]},
  vouchers:{reserve:async()=>{counters.reserve++;return {voucher:{code:'TEST'}};},release:async()=>{counters.release++;},snapshot:v=>v,record:async()=>{}},
  serializeServiceRequest:item=>({id:item.externalId,requestNumber:item.requestNumber,confirmationCode:item.confirmationCode,status:item.status,customerEmail:item.customerEmail}),
  loadServiceCatalog:options.loadServiceCatalog||(async()=>[]),
  loadConversation:options.loadConversation,
  sendBookingRequested:async()=>{counters.receipt++;return {sent:true};},
  sendServiceRequestNotification:async()=>{counters.notify++;if(options.failEmail)throw new Error('Mail unavailable');return {sent:true};},
 });
 app.use((error,req,res,next)=>res.status(500).json({message:'Unable to save request.'}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const post=async(body=payload(),user='client-1')=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/service-requests`,{method:'POST',headers:{'Content-Type':'application/json',...(user?{Authorization:user}:{})},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
 return {post,saved,counters};
}
test('each booking gets one persistent public ID, including when submission is retried',async t=>{
 const f=await fixture(t);
 const first=await f.post(),retry=await f.post();
 assert.equal(first.status,201);assert.equal(retry.status,200);
 assert.match(first.body.item.confirmationCode,/^ECHO-(?:[2-9A-HJ-NP-Z]{4}-){2}[2-9A-HJ-NP-Z]{4}$/);
 assert.equal(first.body.item.confirmationCode,first.body.item.requestNumber);
 assert.equal(retry.body.item.confirmationCode,first.body.item.confirmationCode);
 assert.equal(f.saved.length,1);
});
test('code collisions retry without double claiming a voucher or creating duplicate bookings',async t=>{
 const f=await fixture(t,{codeCollisions:1});
 const result=await f.post({...payload(),voucherCode:'TEST'});
 assert.equal(result.status,201);assert.equal(f.saved.length,1);
 assert.equal(f.counters.codeAttempts,2);assert.equal(f.counters.reserve,1);assert.equal(f.counters.release,0);assert.equal(f.counters.notify,1);
});
test('exhausted code allocation leaves no booking and releases a claimed voucher',async t=>{
 const f=await fixture(t,{codeCollisions:4});
 const result=await f.post({...payload(),voucherCode:'TEST'});
 assert.equal(result.status,500);assert.equal(f.saved.length,0);
 assert.equal(f.counters.codeAttempts,4);assert.equal(f.counters.release,1);assert.equal(f.counters.notify,0);
});

test('submission requires authentication and validates details before persistence',async t=>{
 const f=await fixture(t);assert.equal((await f.post(payload(),null)).status,401);
 assert.equal((await f.post({...payload(),clientSubmissionId:'invalid'})).status,400);
 assert.equal((await f.post({...payload(),event:{...payload().event,eventDate:'2020-01-01'}})).status,400);
 assert.equal(f.saved.length,0);
});
test('lost-response retry returns the same owned request without claiming voucher or emailing twice',async t=>{
 const f=await fixture(t);const body={...payload(),voucherCode:'TEST'};
 const first=await f.post(body);const retry=await f.post(body);
 assert.equal(first.status,201);assert.equal(retry.status,200);assert.equal(retry.body.replayed,true);
 assert.equal(first.body.item.id,retry.body.item.id);assert.equal(f.saved.length,1);
 assert.equal(f.counters.notify,1);assert.equal(f.counters.receipt,1);assert.equal(first.body.customerNotificationSent,true);assert.equal(f.counters.reserve,1);
 assert.equal(retry.body.item.customerEmail,'test@example.invalid');
});
test('changed payload with the same key conflicts; another account has an independent key scope',async t=>{
 const f=await fixture(t);await f.post();
 assert.equal((await f.post({...payload(),event:{...payload().event,phone:'6475550100'}})).status,409);
 assert.equal((await f.post(payload(),'client-2')).status,201);assert.equal(f.saved.length,2);
});
test('simultaneous matching submissions create and notify only once',async t=>{
 const f=await fixture(t);const results=await Promise.all([f.post(),f.post()]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);assert.equal(f.saved.length,1);assert.equal(f.counters.notify,1);
});
test('failed persistence releases its voucher and leaves a retry possible',async t=>{
 const f=await fixture(t,{failSave:true});assert.equal((await f.post({...payload(),voucherCode:'TEST'})).status,500);
 assert.equal(f.saved.length,0);assert.equal(f.counters.release,1);assert.equal(f.counters.notify,0);
});
test('mail failure preserves a successfully saved request',async t=>{
 const f=await fixture(t,{failEmail:true});const result=await f.post();
 assert.equal(result.status,201);assert.equal(result.body.notificationSent,false);assert.equal(f.saved.length,1);
});

test('canonical submissions retain the brief but enforce account identity and reject mismatched services',async t=>{
 const core=require('../src/event-order');
 let order=core.createEventOrder();
 for(const [key,value] of Object.entries({'customer.firstName':'Forged','customer.lastName':'Name','customer.email':'forged@example.invalid','customer.phone':'4165550100','customer.contactMethod':'email','event.type':'wedding','event.date':'2099-10-12','event.startTime':'18:00','event.endTime':'01:00','event.guestCount':100,'event.venue.name':'Test Hall','event.venue.address':'1 Example Street','event.venue.city':'Toronto','event.venue.postalCode':'M1A 1A1','event.venue.country':'Canada','event.venue.setting':'indoor',services:['dj']}))order=core.updateOrderField(order,key,value);
 order.additional.voucherCode='TEST';
 const f=await fixture(t);
 assert.equal((await f.post({...payload(),order,voucherCode:'OTHER'})).status,400);
 assert.equal((await f.post({...payload(),order,items:[{serviceId:'svc-lighting',name:'Lighting',category:'service',quantity:1}]})).status,400);
 const response=await f.post({...payload(),order,status:'confirmed',unitPrice:1});assert.equal(response.status,201,JSON.stringify(response.body));
 assert.equal(f.saved[0].order.customer.firstName,'Test');assert.equal(f.saved[0].order.customer.email,'test@example.invalid');assert.equal(f.saved[0].status,'pending');assert.equal(f.counters.reserve,1);assert.equal(f.saved[0].voucher.code,'TEST');assert.equal(f.saved[0].order.event.venue.name,'Test Hall');
});

test('a successful request can be replayed after its equipment leaves the active catalog',async t=>{
 const options={catalog:[{slug:'speaker',name:'Speaker',category:'sound',minQuantity:1,isActive:true}]};
 const f=await fixture(t,options);const body={...payload(),items:[{serviceId:'speaker',name:'My speaker',category:'sound',quantity:1}]};
 assert.equal((await f.post(body)).status,201);options.catalog=[];
 const retry=await f.post(body);assert.equal(retry.status,200);assert.equal(retry.body.replayed,true);assert.equal(f.saved.length,1);
});

test('protected submissions do not write when unique-index initialization fails',async t=>{
 const f=await fixture(t,{failIndex:true});assert.equal((await f.post()).status,500);assert.equal(f.saved.length,0);assert.equal(f.counters.notify,0);
});

test('booking submission waits for every owned conversation message and snapshots the right draft',async t=>{
 const {randomUUID}=require('node:crypto'),draftId=randomUUID(),first=randomUUID(),last=randomUUID(),calls=[];
 const rows=[{id:first,role:'user',content:'My event',mode:'chat'}];
 const f=await fixture(t,{loadConversation:async(owner,id)=>{calls.push({owner,id});return {messages:rows};}});
 const request={...payload(),draftId,conversationMessageIds:[first,last]};
 assert.equal((await f.post(request)).status,409);assert.equal(f.saved.length,0);
 rows.push({id:last,role:'assistant',content:'Your event plan',mode:'voice'});
 assert.equal((await f.post(request)).status,201);assert.equal(f.saved.length,1);
 assert.deepEqual(calls,[{owner:'client-1',id:draftId},{owner:'client-1',id:draftId}]);
 assert.equal(f.saved[0].conversation.draftId,draftId);assert.deepEqual(f.saved[0].conversation.messages.map(row=>row.id),[first,last]);
 // A later draft conversation cannot alter the submitted booking snapshot.
 rows.push({id:randomUUID(),role:'user',content:'Another booking',mode:'chat'});
 assert.equal(f.saved[0].conversation.messages.length,2);
});

test("cart bookings do not load or wait for a removed AI conversation",async t=>{
 const {randomUUID}=require("node:crypto");let calls=0;
 const f=await fixture(t,{loadConversation:async()=>{calls++;throw Error("Conversation unavailable");}});
 const result=await f.post({...payload(),draftId:randomUUID()});
 assert.equal(result.status,201);assert.equal(calls,0);assert.equal(f.saved.length,1);
});

test('additional Echo offerings survive submission; unavailable services are rejected and retries remain idempotent',async t=>{
 const core=require('../src/event-order');let live=true;
 const f=await fixture(t,{loadServiceCatalog:async()=>[{id:'photo-booth',name:'Photo booth',kind:'service',serviceType:'offering',isActive:live}]});
 let order=core.createEventOrder();
 for(const [key,value] of Object.entries({'event.type':'wedding','event.date':'2099-10-12','event.startTime':'18:00','event.endTime':'01:00','event.guestCount':100,'event.venue.name':'Test Hall','event.venue.address':'1 Example Street','event.venue.city':'Toronto','event.venue.postalCode':'M1A 1A1','event.venue.setting':'indoor',services:['dj'],'music.serviceChoices':{'photo-booth':{requested:true}}}))order=core.updateOrderField(order,key,value);
 const body={...payload(),order};
 const first=await f.post(body);assert.equal(first.status,201,JSON.stringify(first.body));assert.equal(f.saved[0].order.music.serviceChoices['photo-booth'].requested,true);assert.ok(f.saved[0].items.some(row=>row.serviceId==='svc-photo-booth'));
 live=false;assert.equal((await f.post(body)).status,200,'Retry returns the original booking even after a service is unpublished');
 const unavailable=await f.post({...body,clientSubmissionId:'e76f198c-ac91-49f8-b3b8-2cc831cd7f02'});assert.equal(unavailable.status,400);assert.match(unavailable.body.message,/no longer published/);
 assert.equal(f.saved.length,1);
});

test('required additional services follow tree availability and do not block bookings when all offerings are hidden',async t=>{
 const core=require('../src/event-order');let live=false;
 const f=await fixture(t,{loadServiceCatalog:async()=>[{id:'photo-booth',name:'Photo booth',kind:'service',serviceType:'offering',isActive:live}]});
 let order=core.createEventOrder();
 for(const [key,value] of Object.entries({'event.type':'wedding','event.date':'2099-10-12','event.startTime':'18:00','event.endTime':'01:00','event.guestCount':100,'event.venue.name':'Test Hall','event.venue.address':'1 Example Street','event.venue.city':'Toronto','event.venue.postalCode':'M1A 1A1','event.venue.setting':'indoor',services:['dj']}))order=core.updateOrderField(order,key,value);
 try{
  core.registerServiceChoiceFields([{id:'photo-booth',name:'Photo booth',kind:'service',serviceType:'offering',isActive:true}]);core.applyBookingRules({'music.serviceChoices.photo-booth.requested':{required:true}});
  const hidden=await f.post({...payload(),order});assert.equal(hidden.status,201,JSON.stringify(hidden.body));
  live=true;const required=await f.post({...payload(),order,clientSubmissionId:'e76f198c-ac91-49f8-b3b8-2cc831cd7f03'});assert.equal(required.status,400);assert.ok(required.body.fields.includes('music.serviceChoices.photo-booth.requested'));
 }finally{core.applyBookingRules({});}
});
