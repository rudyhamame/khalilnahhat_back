const journey=require('./booking-journey');
const failure=(message,status=400)=>Object.assign(new Error(message),{status});
// A code added through booking edits must become the same validated, claimed
// snapshot as a code supplied with the original booking. Never claim it twice.
async function attachBookingVoucher(booking,{vouchers=require('./vouchers')}={}){
 const code=String(booking.order?.additional?.voucherCode||booking.voucher?.code||'').trim().toUpperCase();
 if(!code)return null;
 if(booking.voucher?.code===code)return booking.voucher;
 if(booking.voucher?.code)throw failure('A different voucher already belongs to this booking.');
 if(booking.quotedAt||!journey.rule(booking.status).repriceable||(booking.payments||[]).some(payment=>!payment.voided))throw failure('A voucher can only be added to an unpaid booking before its quote is sent.',409);
 if(!booking.userId)throw failure('A voucher needs the booking client account.');
 const owner={_id:booking.userId,firstName:booking.customerName||'',lastName:'',email:booking.customerEmail||''};
 const existing=await vouchers.Redemption.findOne({requestId:booking.externalId,code}).lean();
 let claimed;
 if(!existing){claimed=await vouchers.reserve(code,owner);if(claimed.error)throw failure(claimed.error);}
 const snapshot=vouchers.snapshot(existing||claimed.voucher);
 booking.voucher=snapshot;
 try{await booking.save();}catch(error){booking.voucher=null;if(claimed)await vouchers.release(claimed.voucher);throw error;}
 if(claimed)try{await vouchers.record(claimed.voucher,owner,booking);}catch(error){console.error('Voucher redemption record failed:',error.name);}
 return snapshot;
}
function registerBookingVoucher(app,{requireAdmin,Model=require('./models').ServiceRequest,attach=attachBookingVoucher}){
 app.post('/api/admin/service-requests/:id/voucher',requireAdmin,async(req,res)=>{
  try{
   const booking=await Model.findOne({externalId:req.params.id});if(!booking)return res.status(404).json({message:'Booking not found.'});
   if(req.body?.quoteRevision!==undefined&&req.body.quoteRevision!==(booking.quoteRevision||0))return res.status(409).json({message:'The booking changed. Reload before applying its voucher.'});
   const voucher=await attach(booking);return res.json({voucher});
  }catch(error){return res.status(error.name==='VersionError'?409:error.status||503).json({message:error.name==='VersionError'?'The booking changed. Reload before applying its voucher.':error.status?error.message:'The voucher could not be loaded. Please retry.'});}
 });
}
module.exports={attachBookingVoucher,registerBookingVoucher};
