const {test}=require('node:test');
const assert=require('node:assert/strict');
const {registerQuoteLifecycle}=require('./quote-lifecycle');
const core=require('./event-order');
const routes={};let sr;
registerQuoteLifecycle({post:(path,...handlers)=>routes[path]=handlers.at(-1)},{requireAuth:1,requireAdmin:1,Model:{findOne:async()=>sr},serialize:x=>x,loadEquipment:async()=>[
 {slug:'speaker',name:'Speaker',category:'sound',isActive:true,minQuantity:2,stockTracked:true,quantityOwned:4},
 {slug:'sold-out',name:'Sold out',category:'sound',isActive:true,minQuantity:1,stockTracked:true,quantityOwned:0},
]});
function booking(){const order=core.createEventOrder();Object.assign(order.customer,{firstName:'A',lastName:'B',email:'a@b.co',phone:'+14165550101',contactMethod:'email'});Object.assign(order.event,{type:'wedding',date:'2099-01-01',startTime:'18:00',endTime:'23:00',guestCount:50,venue:{name:'Hall',address:'1 St',city:'Toronto',country:'Canada'}});order.services=['dj'];order.music.djRequested=true;return {userId:'owner',status:'pending',quoteRevision:2,order,event:{},payments:[],items:[{serviceId:'svc-dj',quantity:1,unitPrice:100}],save:async function(){this.saved=true;}};}
async function save(value,extra={},admin=false,user='owner'){const res={code:200,status(c){this.code=c;return this;},json(body){this.body=body;return this;}};await routes[`/api/service-requests/:id/${admin?'admin-':''}order-edit`]({params:{id:'booking'},authUser:{_id:user},body:{path:'equipment',value,quoteRevision:2,...extra}},res);return res;}
test('owner and admin save canonical equipment, synchronize quote lines and remove quantities',async()=>{
 for(const admin of [false,true]){sr=booking();let res=await save([{id:'speaker',name:'Forged',quantity:2}],{},admin,admin?'admin':'owner');assert.equal(res.code,200,JSON.stringify(res.body));assert.deepEqual(sr.order.equipment,[{id:'speaker',name:'Speaker',quantity:2}]);assert.equal(sr.items.length,2);assert.equal(sr.items[0].unitPrice,100);assert.equal(sr.quoteRevision,3);assert.equal(sr.order.rental.requested,true);
 res=await save([],{quoteRevision:3},admin,admin?'admin':'owner');assert.equal(res.code,200);assert.equal(sr.items.length,1);assert.deepEqual(sr.order.equipment,[]);}
});
test('equipment changes withdraw existing quotes only after acknowledgement',async()=>{
 sr=booking();sr.status='quoted';sr.availabilityAcceptedAt=new Date();sr.items.push({serviceId:'speaker',quantity:2,unitPrice:75});
 let res=await save([{id:'speaker',quantity:3}]);assert.equal(res.body.code,'RESET_REQUIRED');assert.ok(!sr.saved);
 res=await save([{id:'speaker',quantity:3}],{acknowledgeReset:true});assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(sr.status,'pending');assert.equal(sr.items[1].unitPrice,75);assert.equal(sr.items[1].quantity,3);assert.equal(sr.availabilityAcceptedAt,null);
});
test('reject unavailable, unknown, duplicate, below-minimum, excess-stock and stale selections',async()=>{
 for(const selection of [[{id:'speaker',quantity:1}],[{id:'speaker',quantity:5}],[{id:'sold-out',quantity:1}],[{id:'unknown',quantity:1}],[{id:'speaker',quantity:2},{id:'speaker',quantity:2}]]){sr=booking();const res=await save(selection);assert.equal(res.code,400,JSON.stringify(res.body));assert.ok(!sr.saved);}
 sr=booking();assert.equal((await save([{id:'speaker',quantity:2}],{quoteRevision:1})).code,409);assert.ok(!sr.saved);
 sr=booking();assert.equal((await save([{id:'speaker',quantity:2}],{},false,'other')).code,404);
 sr=booking();sr.payments=[{voided:false,amountCents:100}];assert.equal((await save([{id:'speaker',quantity:2}])).code,409);assert.ok(!sr.saved);
 sr=booking();sr.status='accepted';assert.equal((await save([{id:'speaker',quantity:2}],{acknowledgeReset:true})).code,409);assert.ok(!sr.saved);
});
test('undo keeps quote items synchronized with the restored rental selection',async()=>{
 sr=booking();assert.equal((await save([{id:'speaker',quantity:2}])).code,200);
 const res={code:200,status(c){this.code=c;return this;},json(body){this.body=body;return this;}};
 await routes['/api/service-requests/:id/undo-modification']({params:{id:'booking'},authUser:{_id:'owner'},body:{}},res);
 assert.equal(res.code,200,JSON.stringify(res.body));assert.deepEqual(sr.order.equipment,[]);assert.equal(sr.items.length,1);assert.equal(sr.items[0].serviceId,'svc-dj');assert.equal(sr.quoteRevision,4);
});
