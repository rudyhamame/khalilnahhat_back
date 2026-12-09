const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {registerBookingRoom,layoutSchema}=require('./booking-room');
const layout=()=>({revision:0,positions:{'speaker:0':{x:3,z:2,rotation:Math.PI/2}},plan:{room:{auto:false,width:18,depth:14},columns:2,tables:8},extras:{cake:true,sweetheart:false}});

test('room validation rejects invalid poses, private guest lists and unexpected fields',()=>{
 assert.equal(layoutSchema.safeParse(layout()).success,true);
 for(const patch of [{positions:{'speaker:0':{x:Infinity,z:0,rotation:0}}},{positions:{'speaker:0':{x:101,z:0,rotation:0}}},{plan:{...layout().plan,guests:{1:[{first:'Private guest'}]}}},{revision:-1},{positions:JSON.parse('{"__proto__":{"x":0,"z":0,"rotation":0}}')}])assert.equal(layoutSchema.safeParse({...layout(),...patch}).success,false,JSON.stringify(patch));
});

test('admin saves per-booking rooms, owners can save counts and furniture, clients cannot reposition equipment and stale saves cannot overwrite',async t=>{
 const bookings=new Map([['one',{externalId:'one',userId:'owner',roomLayout:null,status:'quoted',quoteRevision:3}],['two',{externalId:'two',userId:'another',roomLayout:null}]]);
 const Model={findOne:async q=>bookings.get(q.externalId),findOneAndUpdate:async(q,update)=>{const row=bookings.get(q.externalId),revision=row.roomLayout?.revision||0;if(revision!==(q['roomLayout.revision']??0))return null;row.roomLayout=structuredClone(update.$set.roomLayout);return row;}};
 const auth=(req,res,next)=>{if(!req.headers['x-user'])return res.status(401).json({});req.authUser={_id:req.headers['x-user'],isAdmin:req.headers['x-user']==='admin'};next();};
 const admin=(req,res,next)=>auth(req,res,()=>req.authUser.isAdmin?next():res.status(403).json({}));
 const app=express();app.use(express.json());registerBookingRoom(app,{requireAuth:auth,requireAdmin:admin,Model});
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const call=(user,id,body,method=body?'PUT':'GET')=>fetch(`http://127.0.0.1:${server.address().port}/api/service-requests/${id}/room`,{method,headers:{...(user?{'x-user':user}:{}),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
 assert.equal((await call(null,'one')).status,401);
 assert.equal((await call('another','one')).status,404);
 assert.equal((await call('owner','one',layout())).status,403);
 assert.equal((await call('admin','missing',layout())).status,404);
 const saved=await call('admin','one',layout());assert.equal(saved.status,200);assert.equal((await saved.json()).layout.revision,1);
 const own=await call('owner','one');assert.equal(own.headers.get('cache-control'),'private, no-store');assert.deepEqual((await own.json()).layout.positions,layout().positions);
 assert.equal((await (await call('another','two')).json()).layout,null,'another booking remains untouched');
 assert.equal((await call('admin','one',layout())).status,409);
 assert.equal((await call('admin','one',{...layout(),revision:1})).status,200);
 const counts={revision:2,columns:3,tables:5};
 assert.equal((await call('another','one',counts,'PATCH')).status,404);
 assert.equal((await call('owner','one',{...counts,positions:{}},'PATCH')).status,400,'clients cannot replace equipment positions');
 assert.equal((await call('owner','one',counts,'PATCH')).status,200);
 assert.deepEqual(bookings.get('one').roomLayout.positions,layout().positions);
 assert.deepEqual(bookings.get('one').roomLayout.plan.room,layout().plan.room);
 assert.equal(bookings.get('one').roomLayout.plan.columns,3);assert.equal(bookings.get('one').roomLayout.plan.tables,5);
 const furniture={'room:table:1':{x:-3,z:2,rotation:0.5},'room:column:1':{x:4,z:3,rotation:0}};
 assert.equal((await call('owner','one',{...counts,revision:3,furniturePositions:{'speaker:0':{x:0,z:0,rotation:0}}},'PATCH')).status,400,'client furniture changes cannot include equipment');
 assert.equal((await call('owner','one',{...counts,revision:3,furniturePositions:furniture},'PATCH')).status,200);
 for(const [key,pose] of Object.entries(furniture))assert.deepEqual(bookings.get('one').roomLayout.positions[key],pose);
 assert.deepEqual(bookings.get('one').roomLayout.positions['speaker:0'],layout().positions['speaker:0']);
 assert.equal((await call('owner','one',counts,'PATCH')).status,409);
 assert.equal(bookings.get('one').status,'quoted');assert.equal(bookings.get('one').quoteRevision,3,'placement does not restart the quote journey');
});
