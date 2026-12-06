const {test}=require('node:test');
const assert=require('node:assert/strict');
const {syncBookingProfile,saveProfileAndBookings}=require('./booking-profile');
const {createEventOrder,applyAccountProfile}=require('./eventOrderCore.mjs');
const clock=()=>Date.parse('2026-11-28T12:00:00Z');
const original={_id:'owner',firstName:'Old',lastName:'Name',email:'old@example.com',phoneNumber:'+14165550123',company:'Old Co',preferredContact:'email',phoneContact:'call'};
const updated={...original,firstName:'New',lastName:'Client',phoneNumber:'+14165550999',company:'New Co',preferredContact:'any',phoneContact:'sms'};
function booking(overrides={}){const order=applyAccountProfile(createEventOrder(),original);order.event.date='2099-01-01';return {userId:'owner',status:'quoted',order,event:{eventDate:'2099-01-01',phone:original.phoneNumber},customerName:'Old Name',customerEmail:original.email,quoteRevision:4,availabilityAcceptedAt:'keep',payments:[],items:[{serviceId:'svc-dj',unitPrice:100}],save:async function(options){this.saved=(this.saved||0)+1;this.session=options.session;},...overrides};}
const model=rows=>({find(query){assert.equal(query.userId,'owner');assert.equal(query.status.$ne,'cancelled');return {session(session){assert.equal(session,'transaction');return Promise.resolve(rows);},then(resolve,reject){return Promise.resolve(rows).then(resolve,reject);}};}});
test('one Personal info save updates all active owned bookings with one contact-only modification each',async()=>{
 const first=booking(),second=booking({status:'confirmed',payments:[{amountCents:1000}]});const previousOrder=structuredClone(first.order);
 const result=await syncBookingProfile(updated,{Booking:model([first,second]),session:'transaction',now:clock});assert.equal(result.length,2);
 for(const item of result){assert.equal(item.customerName,'New Client');assert.equal(item.order.customer.phone,updated.phoneNumber);assert.equal(item.order.customer.company,'New Co');assert.equal(item.event.phone,updated.phoneNumber);assert.equal(item.modificationCount,1);assert.equal(item.modificationHistory.length,1);assert.equal(item.modificationHistory[0].source,'personal-info');assert.equal(item.modificationHistory[0].actorRole,'client');assert.equal(item.modificationHistory[0].before.customer.firstName,'Old');assert.equal(item.modificationHistory[0].after.customer.firstName,'New');assert.equal(item.quoteRevision,5);assert.equal(item.session,'transaction');assert.equal(item.availabilityAcceptedAt,item===first?null:'keep');assert.equal(item.items[0].unitPrice,item===first?null:100);}
 assert.equal(first.status,'pending');assert.equal(second.status,'confirmed');assert.equal(previousOrder.customer.firstName,'Old');
 assert.equal((await syncBookingProfile(updated,{Booking:model(result),now:clock})).length,0);assert.equal(first.modificationCount,1);
});
test('cancelled, past, foreign-owned and orderless bookings are untouched',async()=>{
 const past=booking();past.order.event.date='2020-01-01';
 const rows=[past,booking({userId:'other'}),booking({status:'cancelled'}),booking({order:null})];assert.deepEqual(await syncBookingProfile(updated,{Booking:model(rows),now:clock}),[]);assert.ok(rows.every(item=>!item.saved));
});
test('verified email changes update both booking delivery address and the Personal info snapshot',async()=>{
 const item=booking();await syncBookingProfile({...original,email:'verified@example.com'},{Booking:model([item]),now:clock});assert.equal(item.customerEmail,'verified@example.com');assert.equal(item.order.customer.email,'verified@example.com');assert.equal(item.modificationCount,1);
});
test('profile and booking writes share one transaction; preference-only/no-op saves add no modification',async()=>{
 const item=booking(),user={...original,save:async function(options){assert.equal(options.session,'transaction');}};const User={findById:id=>{assert.equal(id,'owner');return {session:async()=>user};}};
 const transact=async work=>work('transaction');
 await saveProfileAndBookings('owner',{firstName:'New'},{User,Booking:model([item]),transact,now:clock});assert.equal(user.firstName,'New');assert.equal(item.modificationCount,1);assert.equal(item.session,'transaction');
 await saveProfileAndBookings('owner',{firstName:'New',emailNotifications:false},{User,Booking:model([item]),transact,now:clock});assert.equal(item.modificationCount,1);
 const failure=booking();failure.save=async()=>{throw new Error('Booking write failed');};await assert.rejects(saveProfileAndBookings('owner',{lastName:'Changed'},{User,Booking:model([failure]),transact,now:clock}),/Booking write failed/);
});
test('booking undo cannot change account-owned Personal info',async()=>{
 const item=booking();await syncBookingProfile(updated,{Booking:model([item]),now:clock});const saves=item.saved;
 const routes={};require('./quote-lifecycle').registerQuoteLifecycle({post:(path,...handlers)=>routes[path]=handlers.at(-1)},{requireAuth:1,requireAdmin:1,Model:{findOne:async()=>item},serialize:x=>x});
 const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await routes['/api/service-requests/:id/undo-modification']({params:{id:'booking'},authUser:{_id:'owner'},body:{index:0}},res);assert.equal(res.code,409);assert.match(res.body.message,/Personal info tab/);assert.equal(item.saved,saves);assert.equal(item.order.customer.firstName,'New');
});
test('contact changes after a reported deposit preserve acceptance, report and prices',async()=>{
 const at=new Date('2099-01-01'),item=booking({status:'accepted',acceptedAt:at,quotedAt:at,depositSentAt:at});
 await syncBookingProfile(updated,{Booking:model([item]),now:clock});
 assert.equal(item.status,'accepted');assert.equal(item.acceptedAt,at);assert.equal(item.depositSentAt,at);assert.equal(item.items[0].unitPrice,100);
 assert.equal(item.customerName,'New Client');
});
