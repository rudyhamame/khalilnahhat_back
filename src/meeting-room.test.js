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
  const Model={findOne:()=>({sort:async()=>clock.appointment===false?null:({start,durationMin:30})}),findById:async()=>row?{...row}:null,find:async()=>row?[{...row}]:[],updateOne:async(query,update)=>{if(!row||row.status!=='booked'||row.clientJoinedAt||String(row.bookedBy)!==String(query.bookedBy))return {matchedCount:0};Object.assign(row,update.$set);return {matchedCount:1};},findOneAndDelete:async query=>{assert.equal(query.status,'booked');assert.equal(query.mode,'online');assert.deepEqual(query.clientJoinedAt,{$type:'date'});if(!row||!row.clientJoinedAt)return null;const previous=row;row=null;return previous;}};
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
  assert.equal((await app.call('guest','/signal',{type:'offer',data:{sdp:'x',kind:'voice'}})).status,403); // a client can never start a call
  assert.equal((await app.call('host','/signal',{type:'offer',data:{sdp:'x',kind:'voice'}})).status,200);
  assert.equal((await app.call('guest','/signal',{type:'evil'})).status,400);
  const offerPoll=await (await app.call('guest','/poll?signal=0')).json();
  assert.equal(offerPoll.signals.length,1);assert.equal(offerPoll.signals[0].type,'offer');
  assert.equal((await (await app.call('host','/poll')).json()).signals.length,0);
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

test('a client cannot ring the admin, and the admin may call only during an active appointment',async()=>{
  const clock={t:start.getTime()+3600000},app=await boot(clock); // an hour in: the 30-minute appointment has ended
  assert.equal((await app.incoming('guest')).status,403);
  assert.deepEqual((await (await app.incoming('host')).json()).items,[]);
  assert.equal((await app.call('guest','/signal',{type:'offer',data:{sdp:'x',kind:'video'}})).status,403);
  assert.deepEqual((await (await app.incoming('host')).json()).items,[]);
  assert.equal((await app.call('host','/signal',{type:'offer',data:{sdp:'x',kind:'voice'}})).status,409); // appointment over
  clock.t=start.getTime()-20*60000; // 20 minutes before: active window
  assert.equal((await app.call('host','/signal',{type:'offer',data:{sdp:'x',kind:'voice'}})).status,200);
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
 const app=await boot({t:start.getTime()-10*60000});
 try{
  for(const path of ['', '/poll', '/message', '/signal'])assert.equal((await app.bookingCall('stranger',path,path==='/message'?{text:'Private?'}:path==='/signal'?{type:'offer'}:undefined)).status,404);
  const guest=await(await app.bookingCall('guest')).json();assert.equal(guest.bookingId,'ECHO-ROOM');assert.equal(guest.role,'guest');assert.ok(guest.iceServers.length);
  assert.equal((await(await app.bookingCall('host')).json()).role,'host');
  assert.equal(app.meeting().clientJoinedAt,null);
  await app.bookingCall('host','/poll');assert.equal((await(await app.bookingCall('guest','/poll')).json()).peerOnline,null); // before the appointment starts, admin presence is private
  assert.equal((await app.bookingCall('guest','/message',{text:'Can we discuss my booking?'})).status,201);
  const hostPoll=await(await app.bookingCall('host','/poll')).json();assert.equal(hostPoll.messages[0].text,'Can we discuss my booking?');
  const after=hostPoll.messageCursor;assert.deepEqual((await(await app.bookingCall('host',`/poll?message=${after}`)).json()).messages,[]);
  await app.bookingCall('host','/message',{text:'Yes, let’s talk.'});
  assert.equal((await app.bookingCall('guest','/signal',{type:'offer',data:{sdp:'x',kind:'voice'}})).status,403);
  await app.bookingCall('host','/signal',{type:'offer',data:{sdp:'booking-offer',kind:'voice'}});
  const offer=await(await app.bookingCall('guest','/poll')).json();assert.equal(offer.signals[0].data.sdp,'booking-offer');
  await app.bookingCall('guest','/signal',{type:'answer',data:{sdp:'booking-answer'}});
  const answer=await(await app.bookingCall('host','/poll')).json();assert.equal(answer.signals[0].data.sdp,'booking-answer');assert.equal(answer.messages.at(-1).from,'host');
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

test('client offers never ring the host; camera renegotiation cannot become a new call or replay after hangup',async()=>{
 const clock={t:start.getTime()},app=await boot(clock);
 try{
  for(const call of [app.call,app.bookingCall]){
   await call('host','/signal',{type:'hangup'});
   assert.equal((await call('guest','/signal',{type:'answer',data:{sdp:'unsolicited'}})).status,409);
   assert.equal((await call('guest','/signal',{type:'offer',data:{sdp:'new',kind:'video'}})).status,403);
   assert.equal((await call('guest','/signal',{type:'offer',data:{sdp:'fake-update',kind:'video',renegotiate:true}})).status,403);
   assert.equal((await call('host','/signal',{type:'offer',data:{sdp:'host-start',kind:'voice'}})).status,200);
   let poll=await(await call('guest','/poll?signal=0')).json();assert.ok(poll.signals.some(s=>s.type==='offer'&&!s.data.renegotiate));
   assert.equal((await call('guest','/signal',{type:'answer',data:{sdp:'accepted'}})).status,200);
   poll=await(await call('guest','/poll?signal=0')).json();assert.ok(!poll.signals.some(s=>s.type==='offer'&&!s.data.renegotiate),'answered offers must not ring after a refresh');
   assert.equal((await call('guest','/signal',{type:'offer',data:{sdp:'camera-update',kind:'video',renegotiate:true}})).status,200);
   const incoming=await(await app.incoming('host')).json();assert.deepEqual(incoming.items,[]);
   poll=await(await call('host','/poll?signal=0')).json();assert.ok(poll.signals.some(s=>s.data?.renegotiate));
   await call('host','/signal',{type:'hangup'});
   poll=await(await call('host','/poll?signal=0')).json();assert.ok(!poll.signals.some(s=>s.type==='offer'));
   assert.equal((await call('guest','/signal',{type:'offer',data:{sdp:'stale-update',kind:'video',renegotiate:true}})).status,403);
  }
 }finally{app.close();}
});

test('client polls cannot reveal admin presence without an appointment or outside its exact period',async()=>{
 const clock={t:start.getTime()-1},app=await boot(clock);
 try{
  for(const call of [app.call,app.bookingCall]){
   for(const [at,visible] of [[start.getTime()-1,false],[start.getTime(),true],[start.getTime()+30*60000,true],[start.getTime()+30*60000+1,false]]){
    clock.t=at;await call('host','/poll');const poll=await(await call('guest','/poll')).json();assert.equal(poll.presenceVisible,visible);assert.equal(poll.peerOnline,visible?true:null);
   }
  }
  clock.appointment=false;clock.t=start.getTime();await app.bookingCall('host','/poll');const poll=await(await app.bookingCall('guest','/poll')).json();assert.equal(poll.appointment,null);assert.equal(poll.peerOnline,null);assert.equal(poll.presenceVisible,false);
  assert.equal((await app.bookingCall('guest','/message',{text:'Chat remains available.'})).status,201);
 }finally{app.close();}
});
