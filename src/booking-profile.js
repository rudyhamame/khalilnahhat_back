const {accountProfile,applyAccountProfile}=require('./eventOrderCore.mjs');
const plain=value=>value?.toObject?value.toObject():value;
const copy=value=>structuredClone(plain(value));

// Contact changes belong to the account, but each active booking keeps its own
// durable snapshot and one modification entry per Personal info save.
async function syncBookingProfile(user,{Booking=require('./models').ServiceRequest,session,now=Date.now}={}){
 if(require('./admin-role').isAdminUser(user))return [];
 const at=new Date(now()),today=at.toLocaleDateString('en-CA',{timeZone:'America/Toronto'});
 let query=Booking.find({userId:user._id,status:{$ne:require('./booking-journey').STATUS.CANCELLED},order:{$ne:null}});
 if(session)query=query.session(session);
 const changed=[];
 for(const booking of await query){
  if(String(booking.userId)!==String(user._id)||!booking.order||booking.status===require('./booking-journey').STATUS.CANCELLED)continue;
  const before=copy(booking.order),date=before.event?.date||booking.event?.eventDate;
  if(date&&String(date).slice(0,10)<today)continue;
  const after=applyAccountProfile(before,user);
  const profileChanged=Object.entries(accountProfile(user)).some(([path,value])=>JSON.stringify(before.customer?.[path.split('.')[1]]??null)!==JSON.stringify(value??null));
  if(!profileChanged)continue;
  const journey=require('./booking-journey'),previous=require('./booking-availability').availabilityFor(booking),rule=journey.rule(booking.status);
  const freshQuote=rule.repriceable&&!rule.isBooked&&!booking.depositSentAt&&!(booking.payments||[]).some(payment=>!payment.voided);
  if(freshQuote)require('./fresh-booking-quote').archiveQuote(booking);
  const event=copy(booking.event||{});
  booking.modificationHistory=[...(booking.modificationHistory||[])].slice(-19).concat({at,source:'personal-info',actorRole:'client',actorId:String(user._id),before,event,after:copy(after)});
  booking.modificationCount=(booking.modificationCount||0)+1;
  booking.modifiedAt=at;booking.quoteRevision=(booking.quoteRevision||0)+1;
  // A modification undoes the steps after it, like any other edit of a booking the team already acted on: the date confirmation and the quote are withdrawn
  // and the booking goes back for a new availability check (not once it is booked or has a payment).
  if(freshQuote&&(previous.informedAt||rule.showsPrices)){
   if(previous.informedAt)booking.availabilityHistory=[...(booking.availabilityHistory||[]),{...previous,window:booking.availabilityWindow,changedAt:at}];
   booking.availabilityAcceptedAt=null;booking.availabilityUnavailableAt=null;booking.availabilityReason='';booking.availabilityWindow='';
   booking.status=journey.STATUS.PENDING;booking.acceptedAt=null;booking.expiresAt=null;booking.reminderSentAt=null;
  }
  if(freshQuote)require('./fresh-booking-quote').clearQuote(booking);
  booking.order=after;
  booking.customerName=[user.firstName,user.lastName].filter(Boolean).join(' ');
  booking.customerEmail=user.email;
  booking.event={...event,phone:after.customer.phone||'',company:after.customer.company||'',contactMethod:after.customer.contactMethod};
  booking.markModified?.('order');
  await booking.save(session?{session}:{});changed.push(booking);
 }
 return changed;
}
async function saveProfileAndBookings(userId,updates,{User=require('./models').User,Booking=require('./models').ServiceRequest,transact=work=>require('mongoose').connection.transaction(work),now=Date.now}={}){
 return transact(async session=>{
  const user=await User.findById(userId).session(session);
  if(!user)throw Object.assign(new Error('Your account changed. Sign in again.'),{status:401});
  const before=plain(user),previousProfile=accountProfile(before);
  for(const [key,value] of Object.entries(updates))if(value!==undefined)user[key]=value;
  await user.save({session});
  if(JSON.stringify(previousProfile)!==JSON.stringify(accountProfile(user)))await syncBookingProfile(user,{Booking,session,now});
  return user;
 });
}
module.exports={syncBookingProfile,saveProfileAndBookings};
