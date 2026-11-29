const mongoose = require('mongoose');
const {meetingJoinWindow}=require('./meeting-attendance');
// Online meeting room between the booked client and Khalil: WebRTC calls (voice/video) plus text chat.
// Signalling and chat go through this server by polling; the media itself flows peer to peer.
const MINUTE = 60 * 1000;
const rooms = new Map();
const MAX_MESSAGES = 300, MAX_SIGNALS = 400, ROOM_IDLE_MS = 6 * 60 * MINUTE;

const roomOf = id => {
  let room = rooms.get(id);
  if (!room) { room = { signals: { host: [], guest: [] }, messages: [], seen: { host: 0, guest: 0 }, seq: 0, touched: Date.now() }; rooms.set(id, room); }
  room.touched = Date.now();
  if (rooms.size > 500) for (const [key, value] of rooms) if (Date.now() - value.touched > ROOM_IDLE_MS) rooms.delete(key);
  return room;
};
const iceServers = (env = process.env) => {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  const urls = String(env.MEETING_TURN_URLS || '').split(',').map(item => item.trim()).filter(Boolean);
  if (urls.length && env.MEETING_TURN_USERNAME && env.MEETING_TURN_CREDENTIAL) servers.push({ urls, username: env.MEETING_TURN_USERNAME, credential: env.MEETING_TURN_CREDENTIAL });
  return servers;
};

function registerMeetingRoom(app, { requireAuth, Meeting, Booking, env = process.env, now = Date.now }) {
  const roomKey=req=>req.path.startsWith('/api/bookings/')?`booking:${req.params.id}`:req.params.id;
  const routes=suffix=>[`/api/meetings/:id/room${suffix}`,`/api/bookings/:id/room${suffix}`];
  // Only the client who booked an online meeting, or an admin, may enter; clients from 30 minutes before the start until an hour after the end.
  async function access(req, res,recordJoin=false) {
    if(req.path.startsWith('/api/bookings/')){
      const booking=Booking&&await Booking.findOne({externalId:req.params.id,...(!req.authUser.isAdmin?{userId:req.authUser._id}:{})});
      if(!booking){res.status(404).json({message:'Booking not found.'});return null;}
      // The booking's latest booked appointment: once it has ended, the administrator can no longer call the client.
      const appointment=await Meeting.findOne({bookingRequestId:booking.externalId,status:'booked'}).sort({start:-1});
      return {role:req.authUser.isAdmin?'host':'guest',appointment:appointment?{start:appointment.start,durationMin:appointment.durationMin}:null,name:req.authUser.isAdmin?'Khalil':req.authUser.firstName||booking.customerName||'Client',bookingId:booking.externalId,meeting:{id:booking.externalId,bookedByName:booking.customerName,topic:booking.requestNumber||booking.externalId}};
    }
    if (!mongoose.isValidObjectId(req.params.id)) { res.status(404).json({ message: 'Meeting not found.' }); return null; }
    let meeting = await Meeting.findById(req.params.id);
    const user = req.authUser, admin = Boolean(user.isAdmin);
    if (!meeting || meeting.status !== 'booked' || (!admin && String(meeting.bookedBy) !== String(user._id))) { res.status(404).json({ message: 'Meeting not found.' }); return null; }
    if (meeting.mode !== 'online') { res.status(409).json({ message: 'This is an in-person meeting.' }); return null; }
    const at=now(),window=meetingJoinWindow(meeting);
    if(!admin&&at<window.opensAt.getTime()){res.status(403).json({message:'The meeting room opens 30 minutes before the start time.'});return null;}
    if(!admin&&at>window.closesAt.getTime()){res.status(403).json({message:'The meeting join window has closed.'});return null;}
    if(!admin&&recordJoin&&!meeting.clientJoinedAt){
      const joinedAt=new Date(at);
      const result=await Meeting.updateOne({_id:meeting._id||req.params.id,status:'booked',mode:'online',bookedBy:user._id,clientJoinedAt:null},{$set:{clientJoinedAt:joinedAt}});
      if(!result.matchedCount){
        meeting=await Meeting.findById(req.params.id);
        if(!meeting||meeting.status!=='booked'||meeting.mode!=='online'||String(meeting.bookedBy)!==String(user._id)||!meeting.clientJoinedAt){res.status(404).json({message:'Meeting not found.'});return null;}
      }else meeting.clientJoinedAt=joinedAt;
    }
    return { meeting, appointment: { start: meeting.start, durationMin: meeting.durationMin }, role: admin ? 'host' : 'guest', name: admin ? 'Khalil' : (user.firstName || meeting.bookedByName || 'Client') };
  }
  const other = role => (role === 'host' ? 'guest' : 'host');
  const messageView=(item,user)=>{const {senderId,...view}=item;return {...view,canEdit:senderId===String(user._id)};};

  // Admin only: calls from clients that are ringing right now (an offer in the last minute that nobody has answered, declined or ended).
  app.get('/api/meetings/room/incoming', requireAuth, async (req, res) => {
    if (!req.authUser?.isAdmin) return res.status(403).json({ message: 'Admins only.' });
    // Clients cannot initiate calls, so there are no incoming client calls to list.
    res.set('Cache-Control','no-store').json({items:[]});
  });
  app.get(routes(''), requireAuth, async (req, res) => {
    const ctx = await access(req, res,true); if (!ctx) return;
    res.set('Cache-Control', 'no-store').json({ bookingId:ctx.bookingId||null, appointment: ctx.appointment||null, role: ctx.role, name: ctx.name, meeting: { id: ctx.meeting.id, start: ctx.meeting.start, durationMin: ctx.meeting.durationMin, topic: ctx.meeting.topic, clientName: ctx.meeting.bookedByName,clientJoinedAt:ctx.meeting.clientJoinedAt||null }, iceServers: iceServers(env) });
  });
  app.post('/api/meetings/:id/end',requireAuth,async(req,res)=>{
    if(!req.authUser?.isAdmin)return res.status(403).json({message:'Only the host can end a meeting.'});
    const ctx=await access(req,res);if(!ctx)return;
    if(!ctx.meeting.clientJoinedAt)return res.status(409).json({message:'The client has not joined this meeting yet.'});
    const removed=await Meeting.findOneAndDelete({_id:ctx.meeting._id||req.params.id,status:'booked',mode:'online',clientJoinedAt:{$type:'date'}});
    if(!removed)return res.status(404).json({message:'Meeting not found.'});
    rooms.delete(req.params.id);return res.json({ok:true,ended:true});
  });
  // Poll: returns what is new for me (signals, chat) and whether the other person is in the room.
  app.get(routes('/poll'), requireAuth, async (req, res) => {
    const ctx = await access(req, res,true); if (!ctx) return;
    const room = roomOf(roomKey(req)), after = Number(req.query.signal) || 0, afterMessage = Number(req.query.message) || 0;
    room.seen[ctx.role] = now();
    const mine = room.signals[ctx.role];
    const appointment=ctx.appointment,start=appointment?new Date(appointment.start).getTime():NaN,end=start+(appointment?.durationMin||30)*60000;
    const presenceVisible=ctx.role==='host'||Number.isFinite(start)&&now()>=start&&now()<=end;
    for(const item of room.messages){if(item.from!==ctx.role&&!item.deliveredAt){item.deliveredAt=new Date(now()).toISOString();item.revision=++room.seq;}}
    res.set('Cache-Control', 'no-store').json({
      peerOnline: presenceVisible ? now() - room.seen[other(ctx.role)] < 8000 : null,
      presenceVisible,appointment:ctx.appointment||null,
      clientJoinedAt:ctx.meeting.clientJoinedAt||null,
      // Call-setup signals go stale after a minute, and the administrator never receives a call offer: a refreshed page must not ring from an old offer.
      signals: mine.filter(item => {
        if(item.seq<=after||(['offer','answer','candidate'].includes(item.type)&&(!item.at||now()-item.at>60000)))return false;
        if(item.type!=='offer')return true;
        if(item.data?.renegotiate)return Boolean(room.callActive);
        return ctx.role==='guest'&&room.ringing?.from==='host'&&room.ringing.seq===item.seq;
      }),
      messages: room.messages.filter(item => (item.revision||item.seq) > afterMessage).map(item=>messageView(item,req.authUser)),
      messageCursor:room.seq,
    });
  });
  app.post(routes('/signal'), requireAuth, async (req, res) => {
    const ctx = await access(req, res); if (!ctx) return;
    const { type, data } = req.body || {};
    if (!['offer', 'answer', 'candidate', 'hangup', 'decline'].includes(type)) return res.status(400).json({ message: 'Invalid signal.' });
    // Only the administrator starts calls. A client may send an offer only to renegotiate a call that is already established (for example to open their camera).
    const callRoom = roomOf(roomKey(req));
    if (type === 'offer' && ctx.role !== 'host' && !(data?.renegotiate && callRoom.callActive)) return res.status(403).json({ message: 'Only Khalil can start a call.' });
    if(type==='offer'&&data?.renegotiate&&!callRoom.callActive)return res.status(409).json({message:'There is no active call to update.'});
    if(type==='answer'&&!callRoom.callActive&&(!callRoom.ringing||callRoom.ringing.from===ctx.role||now()-callRoom.ringing.at>=60000))return res.status(409).json({message:'There is no incoming call to answer.'});
    // The administrator can start a call only during an active appointment: from 30 minutes before it starts until it ends.
    if (type === 'offer' && ctx.role === 'host' && !data?.renegotiate) { const a = ctx.appointment, t = now(), begins = a ? new Date(a.start).getTime() - 30 * 60000 : Infinity, ends = a ? new Date(a.start).getTime() + (a.durationMin || 30) * 60000 : -Infinity; if (t < begins || t > ends) return res.status(409).json({ message: 'You can only call a client during an active appointment.' }); }
    const size = JSON.stringify(data ?? null).length;
    if (size > 20000) return res.status(413).json({ message: 'Signal too large.' });
    const room = roomOf(roomKey(req));
    if(type==='offer'&&!data?.renegotiate){room.signals={host:[],guest:[]};room.callActive=false;}
    const queue = room.signals[other(ctx.role)];
    queue.push({ seq: ++room.seq, type, data: data ?? null, at: now() });
    // Who is being rung: set by an offer, cleared once it is answered, declined or hung up (the admin's incoming-call check reads this).
    if (type === 'answer') room.callActive = true; else if (type === 'hangup' || type === 'decline') room.callActive = false;
    if (type === 'offer' && !data?.renegotiate) room.ringing = { from: ctx.role, kind: data?.kind === 'video' ? 'video' : 'voice', at: now(),seq:room.seq }; else if (['answer', 'hangup', 'decline'].includes(type)) room.ringing = null; // candidates follow an offer and must not stop the ringing
    if (queue.length > MAX_SIGNALS) queue.splice(0, queue.length - MAX_SIGNALS);
    res.json({ ok: true });
  });
  app.post(routes('/message'), requireAuth, async (req, res) => {
    const ctx = await access(req, res); if (!ctx) return;
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 1000) : '';
    if (!text) return res.status(400).json({ message: 'Write a message first.' });
    const room = roomOf(roomKey(req)), item = { seq: ++room.seq, senderId:String(req.authUser._id), from: ctx.role, name: ctx.name, text, at: new Date(now()).toISOString() };
    room.messages.push(item);
    if (room.messages.length > MAX_MESSAGES) room.messages.splice(0, room.messages.length - MAX_MESSAGES);
    res.status(201).json({ item:messageView(item,req.authUser) });
  });
  app.patch(routes('/message/:messageId'),requireAuth,async(req,res)=>{
    const ctx=await access(req,res);if(!ctx)return;
    const room=roomOf(roomKey(req)),item=room.messages.find(message=>String(message.seq)===req.params.messageId);
    if(!item)return res.status(404).json({message:'Message not found.'});
    if(item.senderId!==String(req.authUser._id))return res.status(403).json({message:'You can only edit your own messages.'});
    const text=typeof req.body?.text==='string'?req.body.text.trim().slice(0,1000):'';
    if(!text)return res.status(400).json({message:'Write a message first.'});
    if(text!==item.text){item.text=text;item.editedAt=new Date(now()).toISOString();item.revision=++room.seq;}
    res.json({item:messageView(item,req.authUser)});
  });
  app.post(routes('/message/seen'),requireAuth,async(req,res)=>{
    const ctx=await access(req,res);if(!ctx)return;
    const ids=req.body?.ids;
    if(!Array.isArray(ids)||ids.length>MAX_MESSAGES||ids.some(id=>!Number.isSafeInteger(id)||id<1))return res.status(400).json({message:'Choose valid messages.'});
    const room=roomOf(roomKey(req)),selected=new Set(ids),items=[];
    for(const item of room.messages){
      if(selected.has(item.seq)&&item.from!==ctx.role){
        if(!item.seenAt){item.seenAt=new Date(now()).toISOString();item.deliveredAt||=item.seenAt;item.revision=++room.seq;}
        items.push(messageView(item,req.authUser));
      }
    }
    res.json({items});
  });
}
module.exports = { registerMeetingRoom, iceServers,forgetMeetingRoom:id=>rooms.delete(String(id)) };
