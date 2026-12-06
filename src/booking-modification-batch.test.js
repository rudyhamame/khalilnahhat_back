const {test}=require('node:test');
const assert=require('node:assert/strict');
const {registerQuoteLifecycle}=require('./quote-lifecycle');
const core=require('./event-order');
const routes={};let sr;
registerQuoteLifecycle({post:(path,...handlers)=>routes[path]=handlers.at(-1)},{requireAuth:1,requireAdmin:1,Model:{findOne:async()=>sr},serialize:x=>x,releaseBooking:async()=>{},sendDecision:async()=>({sent:true}),loadEquipment:async()=>[{slug:'speaker',name:'Speaker',category:'sound',isActive:true,minQuantity:1,stockTracked:true,quantityOwned:4}]});
function booking(){const order=core.createEventOrder();Object.assign(order.customer,{firstName:'A',lastName:'B',email:'a@b.co',phone:'+14165550101',contactMethod:'email'});Object.assign(order.event,{type:'wedding',date:'2099-01-01',startTime:'18:00',endTime:'23:00',guestCount:50,venue:{name:'Hall',address:'1 St',city:'Toronto',country:'Canada'}});order.services=['dj'];order.music.djRequested=true;return {userId:'owner',status:'quoted',quoteRevision:2,availabilityAcceptedAt:new Date(),order,event:{},payments:[],items:[{serviceId:'svc-dj',quantity:1,unitPrice:100}],save:async function(){this.saves=(this.saves||0)+1;}};}
async function save(patches,extra={},admin=false,user='owner'){const res={code:200,status(c){this.code=c;return this;},json(body){this.body=body;return this;}};await routes[`/api/service-requests/:id/${admin?'admin-':''}order-edit`]({params:{id:'booking'},authUser:{_id:user},body:{patches,quoteRevision:2,...extra}},res);return res;}
test('client and admin submit multiple atoms and rental changes as one modification and one reset',async()=>{
 for(const admin of [false,true]){
  sr=booking();const patches=[{path:'event.date',value:'2099-02-02'},{path:'additional.notes',value:'New notes'},{path:'equipment',value:[{id:'speaker',quantity:2}]}];
  let res=await save(patches,{},admin,admin?'admin':'owner');assert.equal(res.body.code,'RESET_REQUIRED');assert.ok(!sr.saves);assert.equal(sr.order.event.date,'2099-01-01');assert.equal(sr.modificationHistory,undefined);
  res=await save(patches,{acknowledgeReset:true},admin,admin?'admin':'owner');assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(sr.saves,1);assert.equal(sr.modificationCount,1);assert.equal(sr.modificationHistory.length,1);assert.equal(sr.modificationHistory[0].actorRole,admin?'admin':'client');assert.equal(sr.modificationHistory[0].actorId,admin?'admin':'owner');assert.equal(sr.availabilityHistory.length,1);assert.equal(sr.quoteRevision,3);assert.equal(sr.order.event.date,'2099-02-02');assert.equal(sr.order.additional.notes,'New notes');assert.equal(sr.items[1].quantity,2);assert.equal(sr.modificationHistory[0].before.event.date,'2099-01-01');assert.equal(sr.modificationHistory[0].after.additional.notes,'New notes');
 }
});
test('type and custom title validate together; admin and client notes both start a clean quote after acknowledgement',async()=>{
 sr=booking();let res=await save([{path:'event.type',value:'other'},{path:'event.title',value:'Community dinner'}],{acknowledgeReset:true});assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(sr.order.event.title,'Community dinner');
 sr=booking();res=await save([{path:'additional.notes',value:'Notes'}],{acknowledgeReset:true},true,'admin');
 assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(sr.status,'pending');assert.equal(sr.quoteRevision,3);assert.equal(sr.modificationCount,1);
 sr=booking();res=await save([{path:'additional.notes',value:'Notes'}]);assert.equal(res.body.code,'RESET_REQUIRED');assert.ok(!sr.saves);
 res=await save([{path:'additional.notes',value:'Notes'}],{acknowledgeReset:true});assert.equal(res.code,200);assert.equal(sr.status,'pending');assert.equal(sr.modificationCount,1);
});
test('batch validation is atomic: bad fields, stock, stale revisions and ownership never partially apply',async()=>{
 const bad=[[{path:'additional.notes',value:'Never apply'},{path:'event.guestCount',value:-1}],[{path:'additional.notes',value:'Never apply'},{path:'customer.email',value:'x@y.co'}],[{path:'additional.notes',value:'Never apply'},{path:'equipment',value:[{id:'speaker',quantity:5}]}],[{path:'additional.notes',value:'A'},{path:'additional.notes',value:'B'}]];
 for(const patches of bad){sr=booking();const before=JSON.stringify(sr.order);const res=await save(patches,{acknowledgeReset:true});assert.equal(res.code,400,JSON.stringify(res.body));assert.equal(JSON.stringify(sr.order),before);assert.ok(!sr.saves);assert.equal(sr.modificationCount,undefined);}
 sr=booking();assert.equal((await save([{path:'additional.notes',value:'A'}],{quoteRevision:1})).code,409);assert.ok(!sr.saves);
 sr=booking();assert.equal((await save([{path:'additional.notes',value:'A'}],{},false,'other')).code,404);
 sr=booking();sr.payments=[{voided:false,amountCents:100}];assert.equal((await save([{path:'event.date',value:'2099-02-02'}],{acknowledgeReset:true})).code,409);assert.ok(!sr.saves);
});
test('each modification archives its old quote and requires new admin availability before a clean quote',async()=>{
 sr=booking();
 const publishedAt=new Date('2026-01-01T12:00:00Z');
 Object.assign(sr,{quotedAt:publishedAt,discountType:'percent',discountValue:20,depositAmount:50,adminNote:'Old quote',
  quoteHistory:[{at:publishedAt,quoteRevision:2}],negotiation:{revision:7,items:[],submittedAt:publishedAt},negotiationHistory:[{revision:7,items:[]}]});
 const res=await save([{path:'additional.notes',value:'New booking version'}],{acknowledgeReset:true});
 assert.equal(res.code,200,JSON.stringify(res.body));
 assert.equal(sr.status,'pending');assert.equal(sr.quotedAt,null);
 assert.equal(sr.items[0].unitPrice,null);assert.equal(sr.discountValue,0);assert.equal(sr.depositAmount,0);assert.equal(sr.adminNote,'');
 assert.equal(sr.negotiation,undefined);assert.equal(sr.negotiationHistory[0].withdrawn,true);
 assert.equal(sr.quoteHistory.length,1);assert.equal(sr.quoteHistory[0].items[0].unitPrice,100);assert.equal(sr.quoteHistory[0].discountValue,20);
 const availability=require('./booking-availability');
 assert.equal(availability.availabilityFor(sr).status,'pending');
 assert.throws(()=>availability.requireAvailability(sr),{code:'AVAILABILITY_REQUIRED'});
 const review={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await routes['/api/service-requests/:id/admin-review']({params:{id:'booking'},body:{decision:'accept',quoteRevision:sr.quoteRevision}},review);
 assert.equal(review.code,200);assert.equal(availability.availabilityFor(sr).status,'available');
 assert.doesNotThrow(()=>availability.requireAvailability(sr));
 assert.equal(sr.items[0].unitPrice,null);assert.equal(sr.quotedAt,null);
 // Even an unpublished working price is emptied by the next modification.
 sr.items[0].unitPrice=75;
 const again=await save([{path:'additional.notes',value:'Another version'}],{quoteRevision:sr.quoteRevision,acknowledgeReset:true});
 assert.equal(again.code,200);assert.equal(sr.items[0].unitPrice,null);assert.equal(availability.availabilityFor(sr).status,'pending');
 assert.equal(sr.quoteHistory.length,1);
 const revision=sr.quoteRevision;
 const last=await save([{path:'additional.notes',value:'Unpublished edit'}],{quoteRevision:revision});
 assert.equal(last.code,200);assert.equal(sr.quoteRevision,revision+1);
});

test('admin can undo another actor’s modification after payment, retaining the voided receipts and modification audit',async()=>{
 sr=booking();sr.status='confirmed';sr.externalId='booking';sr.payments=[{amountCents:5000,paidAt:new Date(),voided:false}];
 const before=structuredClone(sr.order);sr.order.additional.notes='Changed by client';sr.modificationHistory=[{at:new Date(),actorRole:'client',before,after:structuredClone(sr.order)}];sr.modificationCount=1;
 const run=async acknowledgePayments=>{const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await routes['/api/service-requests/:id/admin-undo-modification']({params:{id:'booking'},authUser:{_id:'admin',isAdmin:true},body:{index:0,quoteRevision:2,acknowledgePayments}},res);return res;};
 assert.equal((await run(false)).code,409);assert.ok(!sr.saves);
 const result=await run(true);assert.equal(result.code,200,JSON.stringify(result.body));assert.equal(sr.order.additional.notes,before.additional.notes);assert.equal(sr.payments.length,1);assert.equal(sr.payments[0].voided,true);assert.equal(sr.modificationHistory[0].actorRole,'client');assert.equal(sr.modificationHistory[0].undoneByRole,'admin');assert.ok(sr.modificationHistory[0].undoneAt);assert.equal(sr.status,'pending');
});
