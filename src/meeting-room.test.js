const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const mongoose=require('mongoose');
const {registerMeetingRoom,iceServers}=require('./meeting-room');

const start=new Date('2026-12-01T15:00:00Z'),id=String(new mongoose.Types.ObjectId()),clientId=new mongoose.Types.ObjectId(),stranger=new mongoose.Types.ObjectId();
const meeting={id,status:'booked',mode:'online',start,durationMin:30,bookedBy:clientId,bookedByName:'Ana Client',topic:'Wedding'};
async function boot(clock){
  const users={host:{_id:new mongoose.Types.ObjectId(),isAdmin:true,firstName:'Khalil'},guest:{_id:clientId,firstName:'Ana'},stranger:{_id:stranger,firstName:'X'},host2:{_id:new mongoose.Types.ObjectId(),isAdmin:true,firstName:'Other admin'}};
  const app=express();app.use(express.json());
  let row={...meeting,clientJoinedAt:null,attendanceTrackingStartedAt:new Date(start.getTime()-3600000)};
  const Model={findOne:()=>({sort:async()=>null}),findById:async()=>row?{...row}:null,find:async()=>row?[{...row}]:[],updateOne:async(query,update)=>{if(!row||row.status!=='booked'||row.clientJoinedAt||String(row.bookedBy)!==String(query.bookedBy))return {matchedCount:0};Object.assign(row,update.$set);return {matchedCount:1};},findOneAndDelete:async query=>{assert.equal(query.status,'booked');assert.equal(query.mode,'online');assert.deepEqual(query.clientJoinedAt,{$type:'date'});if(!row||!row.clientJoinedAt)return null;const previous=row;row=null;return previous;}};
  registerMeetingRoom(app,{requireAuth:(req,_res,next)=>{req.authUser=users[req.get('x-user')];next();},Meeting:Model,Booking:{findOne:async query=>query.externalId==='ECHO-ROOM'&&(!query.userId||String(query.userId)===String(clientId))?{externalId:'ECHO-ROOM',customerName:'Ana Client'}:null},now:()=>clock.t});
  const server=await new Promise(r=>{const s=app.listen(0,()=>r(s));});const base=`http://127.0.0.1:${server.address().port}/api/meetings/${id}/room`;
  const incoming=async who=>fetch(`http://127.0.0.1:${server.address().port}/api/meetings/room/incoming`,{headers:{'x-user':who}});
  const call=(who,path,body,method=body?'POST':'GET')=>fetch(base+path,{method,headers:{'Content-Type':'application/json','x-user':who},body:body?JSON.stringify(body):undefined});
  const bookingCall=(who,path='',body,method=body?'POST':'GET')=>fetch(`http://127.0.0.1:${server.address().port}/api/bookings/ECHO-ROOM/room${path}`,{method,headers:{'Content-Type':'application/json','x-user':who},body:body?JSON.stringify(body):undefined});
  return {call,bookingCall,incoming,meeting:()=>row,end:who=>fetch(`http://127.0.0.1:${server.address().port}/api/meetings/${id}/end`,{method:'POST',headers:{'x-user':who}}),close:()=>server.close()};
}
test('only the booked client and an admin may enter, and the client only near the meeting time',async()=>{
  const clock={t:start.getTime()-5*60000},app=await boot(clock);
  assert.equal((await app.call('guest','')).status,200);assert.equal((await app.call('host','')).status,200);
  assert.equal((await app.call('stranger','')).status,404);
  clock.t=start.getTime()-2*3600000;
  assert.equal((await app.call('guest','')).status,403);assert.equal((await app.call('host','')).status,200);
  clock.t=start.getTime()+3*3600000;assert.equal((await app.call('guest','/poll')).status,403);
  app.close();
});
test('signals and chat flow between client and Khalil, with presence',async()=>{
  const clock={t:start.getTime()},app=await boot(clock);
  const room=await (await app.call('guest','')).json();assert.equal(room.role,'guest');assert.ok(room.iceServers.length>=1);
  assert.equal((await (await app.call('host','/poll')).json()).peerOnline,false);
  assert.equal((await (await app.call('guest','/poll')).json()).peerOnline,true);
  assert.equal((await app.call('guest','/signal',{type:'offer',data:{sdp:'x',kind:'video'}})).status,200);
  assert.equal((await app.call('guest','/signal',{type:'evil'})).status,400);
  const hostPoll=await (await app.call('host','/poll?signal=0')).json();
  assert.equal(hostPoll.signals.length,1);assert.equal(hostPoll.signals[0].type,'offer');
  assert.equal((await (await app.call('guest','/poll')).json()).signals.length,0);
  assert.equal((await app.call('host','/message',{text:'  Hello Ana  '})).status,201);
  assert.equal((await app.call('host','/message',{text:'   '})).status,400);
  const guestPoll=await (await app.call('guest','/poll')).json();
  assert.equal(guestPoll.messages[0].text,'Hello Ana');assert.equal(guestPoll.messages[0].from,'host');
  const later=await (await app.call('guest',`/poll?message=${guestPoll.messageCursor}`)).json();assert.equal(later.messages.length,0);
  app.close();
});
test('TURN servers are added only when fully configured',()=>{
  assert.equal(iceServers({}).length,1);
  assert.equal(iceServers({MEETING_TURN_URLS:'turn:t.example:3478',MEETING_TURN_USERNAME:'u',MEETING_TURN_CREDENTIAL:'c'}).length,2);
  assert.equal(iceServers({MEETING_TURN_URLS:'turn:t.example:3478'}).length,1);
});

test('the admin sees a client call while it rings, and not after it is answered, declined or ended',async()=>{
  const clock={t:start.getTime()+3600000},app=await boot(clock); // an hour in: earlier tests' rings in the shared room have expired
  assert.equal((await app.incoming('guest')).status,403);
  assert.deepEqual((await (await app.incoming('host')).json()).items,[]);
  await app.call('guest','/signal',{type:'offer',data:{sdp:'x',kind:'video'}});
  const ringing=(await (await app.incoming('host')).json()).items;
  await app.call('guest','/signal',{type:'candidate',data:{candidate:'c'}}); // ICE candidates follow an offer and must not stop the ring
  assert.equal((await (await app.incoming('host')).json()).items.length,1);
  assert.equal(ringing.length,1);assert.equal(ringing[0].meetingId,id);assert.equal(ringing[0].kind,'video');assert.equal(ringing[0].clientName,'Ana Client');
  clock.t+=61000;assert.deepEqual((await (await app.incoming('host')).json()).items,[]);
  await app.call('guest','/signal',{type:'offer',data:{sdp:'x',kind:'voice'}});
  await app.call('host','/signal',{type:'answer',data:{sdp:'y'}});assert.deepEqual((await (await app.incoming('host')).json()).items,[]);
  app.close();
});

test('only a real client room entry records attendance, and that first join survives later polls',async()=>{
 const clock={t:start.getTime()-31*60000},app=await boot(clock);
 try{
  assert.equal((await app.call('host','')).status,200);assert.equal(app.meeting().clientJoinedAt,null);
  assert.equal((await app.call('guest','')).status,403);assert.equal(app.meeting().clientJoinedAt,null);
  assert.equal((await app.call('stranger','')).status,404);assert.equal(app.meeting().clientJoinedAt,null);
  clock.t=start.getTime()+3*3600000;assert.equal((await app.call('guest','')).status,403);assert.equal(app.meeting().clientJoinedAt,null);
  clock.t=start.getTime()-5*60000;const first=await(await app.call('guest','')).json();assert.equal(first.meeting.clientJoinedAt,new Date(clock.t).toISOString());
  clock.t+=60000;const poll=await(await app.call('guest','/poll')).json();assert.equal(poll.clientJoinedAt,first.meeting.clientJoinedAt);
 }finally{app.close();}
});
test('only the host can end an attended meeting; ending deletes it without reopening its time',async()=>{
 const clock={t:start.getTime()},app=await boot(clock);
 try{
  assert.equal((await app.end('guest')).status,403);
  assert.equal((await app.end('host')).status,409);assert.ok(app.meeting());
  await app.call('guest','');assert.ok(app.meeting().clientJoinedAt);
  assert.equal((await app.end('host')).status,200);assert.equal(app.meeting(),null);
  assert.equal((await app.call('guest','/poll')).status,404);assert.equal((await app.call('host','')).status,404);
 }finally{app.close();}
});

 test('booking rooms allow the booking owner and admin to chat and call without a meeting slot',async()=>{
 const app=await boot({t:start.getTime()-7*24*3600000});
 try{
  for(const path of ['', '/poll', '/message', '/signal'])assert.equal((await app.bookingCall('stranger',path,path==='/message'?{text:'Private?'}:path==='/signal'?{type:'offer'}:undefined)).status,404);
  const guest=await(await app.bookingCall('guest')).json();assert.equal(guest.bookingId,'ECHO-ROOM');assert.equal(guest.role,'guest');assert.ok(guest.iceServers.length);
  assert.equal((await(await app.bookingCall('host')).json()).role,'host');
  assert.equal(app.meeting().clientJoinedAt,null);
  await app.bookingCall('host','/poll');assert.equal((await(await app.bookingCall('guest','/poll')).json()).peerOnline,true);
  assert.equal((await app.bookingCall('guest','/message',{text:'Can we discuss my booking?'})).status,201);
  const hostPoll=await(await app.bookingCall('host','/poll')).json();assert.equal(hostPoll.messages[0].text,'Can we discuss my booking?');
  const after=hostPoll.messageCursor;assert.deepEqual((await(await app.bookingCall('host',`/poll?message=${after}`)).json()).messages,[]);
  await app.bookingCall('host','/message',{text:'Yes, let’s talk.'});
  await app.bookingCall('guest','/signal',{type:'offer',data:{sdp:'booking-offer',kind:'video'}});
  const offer=await(await app.bookingCall('host','/poll')).json();assert.equal(offer.signals[0].data.sdp,'booking-offer');
  await app.bookingCall('host','/signal',{type:'answer',data:{sdp:'booking-answer'}});
  const answer=await(await app.bookingCall('guest','/poll')).json();assert.equal(answer.signals[0].data.sdp,'booking-answer');assert.equal(answer.messages.at(-1).from,'host');
  assert.equal((await app.bookingCall('guest','/message',{text:' '})).status,400);
  assert.equal((await app.bookingCall('guest','/signal',{type:'invalid'})).status,400);
  assert.equal((await app.call('host','/poll')).status,200);
  assert.ok(!(await(await app.call('host','/poll')).json()).messages.some(item=>item.text==='Can we discuss my booking?'));
 }finally{app.close();}
});

test('message edits and sent/delivered/seen receipts synchronize through both room types',async()=>{
 const clock={t:start.getTime()},app=await boot(clock);
 try{
  for(const call of [app.call,app.bookingCall]){
   const sent=await(await call('guest','/message',{text:'First draft'})).json(),seq=sent.item.seq;
   assert.equal(sent.item.canEdit,true);assert.equal(sent.item.deliveredAt,undefined);assert.equal(sent.item.seenAt,undefined);assert.equal(sent.item.senderId,undefined);
   const senderPoll=await(await call('guest','/poll')).json();assert.equal(senderPoll.messages.find(item=>item.seq===seq).deliveredAt,undefined);
   const receiverPoll=await(await call('host','/poll')).json(),delivered=receiverPoll.messages.find(item=>item.seq===seq);
   assert.ok(delivered.deliveredAt);assert.equal(delivered.seenAt,undefined);assert.equal(delivered.canEdit,false);
   assert.equal((await call('host',`/message/${seq}`,{text:'Not mine'},'PATCH')).status,403);
   assert.equal((await call('stranger',`/message/${seq}`,{text:'Private'},'PATCH')).status,404);
   clock.t+=1000;
   await call('host','/message/seen',{ids:[seq]});
   const seen=await(await call('guest',`/poll?message=${senderPoll.messageCursor}`)).json();assert.ok(seen.messages.find(item=>item.seq===seq).seenAt);
   const beforeEdit=await(await call('host','/poll')).json();
   await call('guest','/message',{text:'A newer message'});
   const edit=await(await call('guest',`/message/${seq}`,{text:'Corrected text'},'PATCH')).json();
   assert.equal(edit.item.seq,seq);assert.ok(edit.item.editedAt);assert.equal(edit.item.text,'Corrected text');
   const updates=await(await call('host',`/poll?message=${beforeEdit.messageCursor}`)).json();assert.equal(updates.messages.find(item=>item.seq===seq).text,'Corrected text');assert.ok(updates.messageCursor>=edit.item.revision);
   assert.equal((await call('guest',`/message/${seq}`,{text:'  '},'PATCH')).status,400);
   assert.equal((await call('guest','/message/999999',{text:'Missing'},'PATCH')).status,404);
   assert.equal((await call('guest','/message/seen',{ids:['bad']})).status,400);
   const own=await(await call('host','/message',{text:'Host only'})).json();
   assert.equal((await call('host2',`/message/${own.item.seq}`,{text:'Other host'},'PATCH')).status,403);
   await call('host','/message/seen',{ids:[own.item.seq]});
   assert.equal((await(await call('host','/poll')).json()).messages.find(item=>item.seq===own.item.seq).seenAt,undefined);
  }
 }finally{app.close();}
});
