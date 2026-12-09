const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {registerBookingRoom,seatingSchema}=require('./booking-room');
const {ServiceRequest}=require('./models');
const chart={revision:0,guests:{1:[{id:'guest-1',first:'Private',last:'Guest',gender:'f'}]},counts:{1:6}};
test('private seating is excluded from normal booking queries and validates limits',()=>{
 assert.equal(ServiceRequest.schema.path('privateSeatingPlan').options.select,false);
 assert.equal(seatingSchema.safeParse(chart).success,true);
 for(const patch of [{guests:JSON.parse('{"__proto__":[]}')},{counts:{0:2}},{guests:{1:[{...chart.guests[1][0],first:'x'.repeat(61)}]}},{revision:-1},{room:{}}])assert.equal(seatingSchema.safeParse({...chart,...patch}).success,false);
});
test('only owner can read and save seating; stale updates conflict and shared room never contains guests',async t=>{
 const row={externalId:'one',userId:'owner',roomLayout:{revision:1,positions:{},plan:{tables:2}},privateSeatingPlan:null};
 const Model={findOne:q=>({select:async projection=>{assert.equal(projection,'+privateSeatingPlan');return q.externalId===row.externalId&&String(q.userId)===row.userId?structuredClone(row):null;},then:resolve=>resolve(q.externalId===row.externalId?structuredClone(row):null)}),findOneAndUpdate:async(q,u)=>{if(q.externalId!==row.externalId||q.userId!==row.userId||(row.privateSeatingPlan?.revision||0)!==(q['privateSeatingPlan.revision']||0))return null;row.privateSeatingPlan=structuredClone(u.$set.privateSeatingPlan);return row;}};
 const auth=(req,res,next)=>{if(!req.headers['x-user'])return res.status(401).json({});req.authUser={_id:req.headers['x-user'],isAdmin:req.headers['x-admin']==='1'};next();};
 const app=express();app.use(express.json());registerBookingRoom(app,{requireAuth:auth,requireAdmin:auth,Model});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const call=(user,path='seating',body,admin=false)=>fetch(`http://127.0.0.1:${server.address().port}/api/service-requests/one/${path}`,{method:body?'PUT':'GET',headers:{...(user?{'x-user':user}:{}),'x-admin':admin?'1':'0','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
 assert.equal((await call()).status,401);
 for(const [user,admin] of [['other',false],['admin',true],['owner',true]])for(const body of [undefined,chart])assert.equal((await call(user,'seating',body,admin)).status,404);
 assert.equal((await (await call('owner')).json()).plan,null);
 assert.equal((await call('owner','seating',{...chart,unexpected:true})).status,400);
 const save=await call('owner','seating',chart);assert.equal(save.status,200);assert.equal(save.headers.get('cache-control'),'private, no-store');assert.equal((await save.json()).plan.revision,1);
 const read=await call('owner');assert.deepEqual((await read.json()).plan.guests,chart.guests);
 assert.equal((await call('owner','seating',chart)).status,409);
 const shared=await (await call('owner','room')).json();assert.equal(JSON.stringify(shared).includes('Private'),false);assert.deepEqual(shared,{layout:row.roomLayout});
 assert.equal((await call('owner','seating',{revision:1,guests:{},counts:{}})).status,200);assert.deepEqual(row.privateSeatingPlan.guests,{});
});
