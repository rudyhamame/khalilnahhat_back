const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const mongoose=require('mongoose');

test('isolated real database: client and admin complete the dashboard booking journey',{timeout:180000},async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'echo-booking-journey-'));
 const port=await new Promise(resolve=>{const socket=net.createServer();socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>resolve(port));});});
 const mongo=spawn('mongod',['--bind_ip','127.0.0.1','--port',String(port),'--replSet','bookingQA','--dbpath',directory,'--logpath',path.join(directory,'mongo.log')],{stdio:'ignore'});
 let server;
 t.after(async()=>{
  if(server)await new Promise(resolve=>server.close(resolve));
  await mongoose.disconnect();
  if(mongo.exitCode===null){mongo.kill('SIGTERM');await new Promise(resolve=>mongo.once('exit',resolve));}
  await fs.rm(directory,{recursive:true,force:true});
 });
 const database='echo_isolated_booking_journey';
 const uri=`mongodb://127.0.0.1:${port}/${database}?directConnection=true`;
 process.env.NODE_ENV='test';process.env.MONGODB_URI=uri;process.env.MONGODB_DB_NAME=database;
 t.mock.method(require('dotenv'),'config',()=>({parsed:{}})); // Never load the application's real credentials.
 const nativeFetch=global.fetch,blocked=[];
 t.mock.method(global,'fetch',async(url,...args)=>{
  if(!String(url).startsWith('http://127.0.0.1:')){blocked.push(new URL(String(url)).hostname);throw Error('External traffic is blocked in booking QA');}
  return nativeFetch(url,...args);
 });
 const mail=[];
 for(const module of ['../src/brevo','../src/booking-process-mail','../src/booking-events-mail']){
  const exports=require(module);
  for(const key of Object.keys(exports))if(typeof exports[key]==='function'&&/^(send|notify)/.test(key))t.mock.method(exports,key,async(...args)=>{mail.push({kind:key,args});return {sent:true};});
 }
 t.mock.method(require('../src/admin-alerts'),'alert',async()=>{});
 for(let attempt=0;attempt<60;attempt++){
  try{await mongoose.connect(uri,{serverSelectionTimeoutMS:300});break;}catch{await new Promise(resolve=>setTimeout(resolve,100));}
 }
 assert.equal(mongoose.connection.readyState,1,'temporary MongoDB started');
 await mongoose.connection.db.admin().command({replSetInitiate:{_id:'bookingQA',members:[{_id:0,host:`127.0.0.1:${port}`}]}});
 let primary=false;
 for(let attempt=0;attempt<100;attempt++){
  primary=(await mongoose.connection.db.admin().command({hello:1})).isWritablePrimary;
  if(primary)break;await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.ok(primary);assert.equal(mongoose.connection.db.databaseName,database);
 const {app}=require('../src/server');
 const {User,ServiceRequest,ServicePrice}=require('../src/models');
 const {hashPassword}=require('../src/security');
 const {ADMIN_USERNAME}=require('../src/default-data');
 const core=require('../src/event-order');
 await Promise.all([User.init(),ServiceRequest.init()]);
 const password='Booking-QA-only-328!';
 await User.create({firstName:'Admin',lastName:'QA',username:ADMIN_USERNAME,email:'admin@booking-qa.invalid',passwordHash:await hashPassword(password),isAdmin:true,emailVerified:true});
 await User.create({firstName:'Other',lastName:'QA',username:'other-qa',email:'other@booking-qa.invalid',passwordHash:await hashPassword(password),emailVerified:true});
 await ServicePrice.create({serviceId:'service-dj',name:'QA DJ',amountCents:10000});
 server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const base=`http://127.0.0.1:${server.address().port}/api`;
 const call=async(route,{method='GET',body,token,status=200}={})=>{
  const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();assert.equal(response.status,status,`${method} ${route}: ${JSON.stringify(data)}`);return data;
 };
 await call('/auth/signup',{method:'POST',status:202,body:{firstName:'Client',lastName:'QA',email:'client@booking-qa.invalid',password,phoneNumber:'+14165550123'}});
 await call('/auth/login',{method:'POST',status:403,body:{email:'client@booking-qa.invalid',password}});
 for(let attempt=0;attempt<50&&!mail.some(item=>item.kind==='sendSimpleEmail');attempt++)await new Promise(resolve=>setTimeout(resolve,20));
 const verification=mail.find(item=>item.kind==='sendSimpleEmail').args[0];
 const verificationToken=verification.html.match(/verify-email\?token=([a-f0-9]+)/)[1];
 await call('/auth/verify-email',{method:'POST',body:{token:verificationToken}});
 const login=async email=>(await call('/auth/login',{method:'POST',body:{email,password}})).token;
 const client=await login('client@booking-qa.invalid'),admin=await login('admin@booking-qa.invalid'),other=await login('other@booking-qa.invalid');
 t.diagnostic('PASS: signup, email verification, client/admin login and role separation');
 await call('/service-requests/admin',{token:client,status:401});
 const profile=await call('/auth/profile',{method:'PATCH',token:client,body:{company:'QA Test Company',phoneContact:'call',preferredContact:'email'}});
 assert.equal(profile.user.company,'QA Test Company');
 let order=core.createEventOrder();
 Object.assign(order.event,{type:'wedding',date:'2099-06-20',startTime:'18:00',endTime:'23:00',guestCount:50,venue:{...order.event.venue,name:'QA Test Venue',address:'155 Consumers Road',city:'Toronto',country:'Canada',postalCode:'M2J 4G8',setting:'indoor'}});
 order.music.djRequested=true;order.services=['dj'];order.additional.notes='ISOLATED QA ONLY';
 const draftId=randomUUID();
 const saved=await call('/ai-booking/event-draft',{method:'PUT',token:client,body:{draftId,version:0,order}});
 order=saved.item.order;
 assert.notEqual(order.customer.email,'admin@booking-qa.invalid');
 const submission={clientSubmissionId:randomUUID(),draftId,order,event:core.orderToLegacy(order),items:[{serviceId:'svc-dj',name:'DJ',category:'service',quantity:1}]};
 const receipt=await call('/service-requests',{method:'POST',token:client,body:submission,status:201});
 const id=receipt.item.id,endpoint=`/service-requests/${id}`;
 const replay=await call('/service-requests',{method:'POST',token:client,body:submission});assert.equal(replay.item.id,id);
 assert.equal(await ServiceRequest.countDocuments(),1);
 const snapshots=[];
 const snapshot=async(stage,expected)=>{
  const customer=(await call('/service-requests/mine',{token:client})).items.find(item=>item.id===id);
  const team=(await call('/service-requests/admin',{token:admin})).items.find(item=>item.id===id);
  assert.equal(customer.bookingStatus,expected,stage);assert.equal(team.bookingStatus,expected,stage);
  assert.equal(customer.requestNumber,receipt.item.requestNumber);assert.equal(customer.customerEmail,'client@booking-qa.invalid');
  assert.equal((await call('/service-requests/mine',{token:other})).items.length,0);
  if(customer.total!=null){const balance=Math.max(0,Math.round(customer.total*100)-customer.depositPaidCents)/100;assert.equal(customer.balance,balance,stage+' client balance');assert.equal(team.balance,balance,stage+' admin balance');}
  snapshots.push({stage,expected,client:customer,admin:team});t.diagnostic(`PASS: ${stage} — both dashboard API views agree`);
  return team;
 };
 let current=await snapshot('submitted','requested');
 await call(endpoint+'/accept',{method:'POST',token:client,body:{},status:409});
 const room=`/bookings/${id}/room`;
 await call(room,{token:other,status:404});
 const message=await call(room+'/message',{method:'POST',token:client,body:{text:'QA client message'},status:201});
 assert.ok((await call(room+'/poll',{token:admin})).messages.some(item=>item.text==='QA client message'));
 await call(room+'/message/'+message.item.seq,{method:'PATCH',token:admin,body:{text:'Cannot edit client text'},status:403});
 await call(room+'/message/'+message.item.seq,{method:'PATCH',token:client,body:{text:'QA client correction'}});
 await call(room+'/message',{method:'POST',token:admin,body:{text:'QA admin reply'},status:201});
 assert.ok((await call(room+'/poll',{token:client})).messages.some(item=>item.text==='QA admin reply'));
 await call(room+'/signal',{method:'POST',token:client,body:{type:'offer',data:{type:'offer',sdp:'QA'}},status:403});
 t.diagnostic('PASS: Meet Echo two-way chat, message ownership and client call restrictions');
 await call(endpoint+'/planning',{method:'PUT',token:client,body:{timeline:'Too early'},status:409});
 const quote=()=>({items:[{serviceId:'svc-dj',unitPrice:100}],taxPercent:13,depositAmount:30,validDays:7,discountType:'amount',discountValue:0,paymentInstructions:'Send the deposit using the booking reference.',paymentOptions:['etransfer'],etransferEmail:'payments@booking-qa.invalid',quoteRevision:current.quoteRevision});
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote(),status:409});
 await call(endpoint+'/admin-review',{method:'POST',token:client,body:{decision:'accept'},status:401});
 await call(endpoint+'/admin-review',{method:'POST',token:admin,body:{decision:'accept',quoteRevision:current.quoteRevision}});
 current=await snapshot('availability confirmed','available');
 assert.equal(current.journey.clientNext,'schedule_booking_meeting');
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote(),status:409});
 const times=await call('/meetings/slots',{method:'POST',token:admin,body:{starts:[new Date(Date.now()+3600000).toISOString()],mode:'online'},status:201});
 await call(`/meetings/${times.items[0].id}/book`,{method:'POST',token:client,body:{bookingRequestId:id,purpose:'planning'},status:201});
 current=await snapshot('client scheduled meeting with Echo','available');
 await call(endpoint+'/meeting-completed',{method:'POST',token:client,body:{quoteRevision:current.quoteRevision},status:401});
 // Simulate the appointment having taken place; only admin confirmation advances the booking.
 await require('../src/meetings').Meeting.updateOne({_id:times.items[0].id},{$set:{start:new Date(Date.now()-3600000),clientJoinedAt:new Date(Date.now()-3600000)}});
 await call(endpoint+'/meeting-completed',{method:'POST',token:admin,body:{quoteRevision:current.quoteRevision}});
 current=await snapshot('admin confirmed meeting completed','meeting_completed');assert.equal(current.journey.clientNext,'wait_for_quote');
 assert.equal(await require('../src/meetings').Meeting.countDocuments({bookingRequestId:id,status:'ended'}),1,'completed appointment is retained as ended');
 assert.ok((await call('/meetings/admin',{token:admin})).items.some(item=>item.bookingRequestId===id&&item.status==='ended'));
 assert.ok(current.meetingCompletionHistory.length,'booking keeps meeting completion history');
 await call(endpoint+'/quote',{method:'PATCH',token:client,body:quote(),status:401});
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote()});
 current=await snapshot('quote published','quote_ready');assert.equal(current.total,113);
 await call(endpoint+'/accept',{method:'POST',token:other,body:{},status:404});
 const offer={quoteRevision:current.quoteRevision,negotiationRevision:current.negotiationRevision,message:'QA counteroffer',items:[{serviceId:'svc-dj',quantity:1,unitPrice:90}]};
 await call(endpoint+'/negotiation',{method:'POST',token:client,body:offer,status:410});
 current=await snapshot('retired counteroffer rejected','quote_ready');
 await call(endpoint+'/negotiation/reply',{method:'POST',token:admin,body:{message:'QA revised quote follows'},status:410});
 const previousRevision=current.quoteRevision;
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:{...quote(),negotiationRevision:current.negotiationRevision}});
 current=await snapshot('admin revised quote','quote_ready');
 await call(endpoint+'/accept',{method:'POST',token:client,body:{quoteRevision:previousRevision},status:409});
 const edit={quoteRevision:current.quoteRevision,patches:[{path:'additional.notes',value:'QA changed event notes'}]};
 await call(endpoint+'/order-edit',{method:'POST',token:client,body:edit,status:409});
 await call(endpoint+'/order-edit',{method:'POST',token:client,body:{...edit,acknowledgeReset:true}});
 current=await snapshot('booking modified','requested');
 assert.equal(current.negotiation,null);assert.equal(current.items[0].unitPrice,null);assert.equal(current.quotedAt,null);
 assert.ok(current.quoteHistory.length>=2);assert.equal(current.discountValue,0);
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote(),status:409});
 await call(endpoint+'/admin-review',{method:'POST',token:admin,body:{decision:'accept',quoteRevision:current.quoteRevision}});
 current=await snapshot('availability reconfirmed','available');
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote(),status:409});
 await call(endpoint+'/meeting-completed',{method:'POST',token:admin,body:{quoteRevision:current.quoteRevision}});
 current=await snapshot('admin confirmed follow-up meeting completed','meeting_completed');
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote()});current=await snapshot('fresh quote published','quote_ready');
 await call(endpoint+'/accept',{method:'POST',token:client,body:{quoteRevision:current.quoteRevision}});
 current=await snapshot('client accepted quote','quote_accepted');assert.ok(current.acceptedAt);
 await call(endpoint+'/deposit-sent',{method:'POST',token:other,body:{quoteRevision:current.quoteRevision,confirmation:'DEPOSIT_SENT'},status:404});
 await call(endpoint+'/deposit-sent',{method:'POST',token:client,body:{quoteRevision:current.quoteRevision,confirmation:'DEPOSIT_SENT'}});
 current=await snapshot('client reported deposit sent','deposit_sent');
 assert.ok(current.depositSentAt);assert.equal(current.payments.length,0);assert.equal(current.journey.isBooked,false);assert.equal(current.journey.clientCancellable,false);
 await call(endpoint+'/decline',{method:'POST',token:client,body:{},status:409});
 await call(endpoint+'/client-step-back',{method:'POST',token:client,body:{to:'quote',quoteRevision:current.quoteRevision},status:409});
 await call(endpoint+'/deposit-sent',{method:'POST',token:client,body:{quoteRevision:current.quoteRevision,confirmation:'DEPOSIT_SENT'}});
 const payment=amount=>({kind:'deposit',amount,method:'etransfer'});
 await call(endpoint+'/payments',{method:'POST',token:client,body:payment(30),status:401});
 await call(endpoint+'/payments',{method:'POST',token:admin,body:payment(10),status:201});
 current=await snapshot('partial deposit recorded','deposit_paid');
 assert.equal(current.journey.clientCancellable,false);
 await call(endpoint+'/decline',{method:'POST',token:client,body:{},status:409});
 await call(endpoint+'/client-delete',{method:'POST',token:client,body:{confirmation:'DELETE'},status:409});
 assert.equal((await require('../src/payments').EventBooking.countDocuments()),0);
 await call(endpoint+'/payments',{method:'POST',token:admin,body:payment(20),status:201});
 current=await snapshot('deposit covered and booking confirmed','booked');assert.ok(current.confirmedAt);assert.equal(current.journey.clientCancellable,false);
 await call(endpoint+'/decline',{method:'POST',token:client,body:{},status:409});
 assert.equal((await require('../src/payments').EventBooking.countDocuments()),1);
 await call(endpoint+'/quote',{method:'PATCH',token:admin,body:quote(),status:409});
 await call(endpoint+'/planning',{method:'PUT',token:other,body:{timeline:'Not my event'},status:404});
 await call(endpoint+'/planning',{method:'PUT',token:client,body:{timeline:'18:00 welcome; 19:00 dinner',mustPlay:'QA song'}});
 current=await snapshot('client event planning saved','booked');assert.equal(current.planning.mustPlay,'QA song');
 await call(endpoint+'/payments',{method:'POST',token:admin,body:{kind:'balance',amount:84,method:'etransfer'},status:400});
 // Two administrator tabs submit the same final payment from the same version.
 // Synchronize the reads, while leaving the real MongoDB writes and version check intact.
 const findOne=ServiceRequest.findOne;let reads=0,releaseReads;
 const bothRead=new Promise(resolve=>{releaseReads=resolve;});
 const concurrentRead=t.mock.method(ServiceRequest,'findOne',async function(...args){
  const document=await findOne.apply(this,args);
  if(args[0]?.externalId===id&&reads<2){reads++;if(reads===2)releaseReads();await bothRead;}
  return document;
 });
 const results=await Promise.all([1,2].map(async()=>{
  const response=await fetch(base+endpoint+'/payments',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${admin}`},body:JSON.stringify({kind:'balance',amount:83,method:'etransfer'})});
  return {status:response.status,body:await response.json()};
 }));
 concurrentRead.mock.restore();
 assert.equal(results.filter(result=>result.status===201).length,1,'exactly one final payment is recorded');
 assert.equal(results.find(result=>result.status!==201).status,409,JSON.stringify(results.map(result=>({status:result.status,message:result.body.message}))));
 current=await snapshot('final balance paid','paid_in_full');assert.equal(current.depositPaidCents,11300);
 await call(endpoint+'/payments',{method:'POST',token:admin,body:{kind:'balance',amount:1,method:'etransfer'},status:400});
 // Administrative rollback keeps ledger receipts and the old milestones.
 await call(endpoint+'/admin-undo-step',{method:'POST',token:client,body:{stage:'booked',quoteRevision:current.quoteRevision},status:401});
 await call(endpoint+'/admin-undo-step',{method:'POST',token:admin,body:{stage:'booked',quoteRevision:current.quoteRevision-1},status:409});
 let corrected=(await call(endpoint+'/admin-undo-step',{method:'POST',token:admin,body:{stage:'paid_in_full',quoteRevision:current.quoteRevision,acknowledgePayments:true,stepKey:'paid_in_full',stepAt:current.payments.at(-1).paidAt}})).item;
 assert.equal(corrected.bookingStatus,'booked');assert.ok(corrected.payments.at(-1).voided);
 corrected=(await call(endpoint+'/admin-undo-step',{method:'POST',token:admin,body:{stage:'booked',quoteRevision:corrected.quoteRevision,stepKey:'booked',stepAt:current.confirmedAt}})).item;
 assert.equal(corrected.bookingStatus,'deposit_paid');
 assert.equal(await require('../src/payments').EventBooking.countDocuments({requestId:id}),0,'undo confirmation releases the reservation');
 await call(endpoint+'/admin-undo-step',{method:'POST',token:admin,body:{stage:'available',quoteRevision:corrected.quoteRevision},status:409});
 corrected=(await call(endpoint+'/admin-undo-step',{method:'POST',token:admin,body:{stage:'available',quoteRevision:corrected.quoteRevision,acknowledgePayments:true,stepKey:'available',stepAt:current.availabilityAcceptedAt}})).item;
 assert.equal(corrected.bookingStatus,'requested');assert.equal(corrected.payments.length,current.payments.length);assert.ok(corrected.payments.every(payment=>payment.voided));assert.equal(corrected.adminUndoHistory.length,3);
 const adminModification=corrected.modifications.findIndex(entry=>entry.adminCanUndo);
 assert.ok(adminModification>=0);
 corrected=(await call(endpoint+'/admin-undo-modification',{method:'POST',token:admin,body:{index:adminModification,quoteRevision:corrected.quoteRevision}})).item;
 assert.equal(corrected.bookingStatus,'requested');assert.equal(corrected.modifications[adminModification].undone,true);
 t.diagnostic('PASS: admin-only stage and modification undo, stale revision protection, receipt retention and reservation release');
 assert.equal(blocked.length,0,'no provider, email, or production network requests');
 if(process.env.ECHO_BOOKING_QA_SNAPSHOTS)await fs.writeFile(process.env.ECHO_BOOKING_QA_SNAPSHOTS,JSON.stringify({database,stages:snapshots,externalRequests:blocked},null,2));
 t.diagnostic(`PASS: ${snapshots.length} milestones, actual HTTP authentication, isolated MongoDB persistence, no external traffic`);
});
