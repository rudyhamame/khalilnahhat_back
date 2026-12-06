const journey=require('./booking-journey');
const {STATUS}=journey;
const {archiveQuote,clearQuote}=require('./fresh-booking-quote');
const STAGES=['available','meeting_completed','quote_ready','quote_accepted','deposit_sent','deposit_paid','booked','paid_in_full','negotiation','cancelled','expired'];
const failure=message=>Object.assign(Error(message),{status:409});
const livePayments=sr=>(sr.payments||[]).filter(payment=>!payment.voided);
const clearsPayments=stage=>!['booked','paid_in_full','negotiation','expired','cancelled'].includes(stage);

// Administrative corrections keep the original quote, payment and modification history.
function undoBookingStage(sr,stage,{acknowledgePayments=false,resetBooking=false,now=new Date()}={}){
 if(!STAGES.includes(stage))throw failure('Choose a booking step to undo.');
 const fromStage=journey.bookingStatusOf(sr),paid=livePayments(sr);
 const facts=journey.rule(sr.status);
 const reached={available:sr.availabilityAcceptedAt||sr.availabilityUnavailableAt,meeting_completed:sr.meetingCompletedAt,quote_ready:sr.quotedAt,quote_accepted:sr.acceptedAt||facts.canRecordDeposit||facts.isBooked,deposit_sent:sr.depositSentAt,deposit_paid:paid.some(payment=>payment.amountCents>0),booked:facts.isBooked,paid_in_full:fromStage==='paid_in_full',negotiation:sr.negotiation||sr.changeRequestedAt,cancelled:sr.status===STATUS.CANCELLED,expired:sr.quotedAt};
 if(!reached[stage]&&!(resetBooking&&stage==='available'))throw failure('This step is no longer active. Reload the booking.');
 if((clearsPayments(stage)||stage==='paid_in_full')&&paid.length&&!acknowledgePayments)throw failure('Confirm that recorded payments will be voided. The payment history is retained; this does not issue a refund.');
 const originalAt=({available:sr.availabilityAcceptedAt||sr.availabilityUnavailableAt,meeting_completed:sr.meetingCompletedAt,quote_ready:sr.quotedAt,quote_accepted:sr.acceptedAt,deposit_sent:sr.depositSentAt,cancelled:sr.cancelledAt,expired:sr.expiresAt})[stage]||(stage==='booked'?sr.confirmedAt:stage==='deposit_paid'?paid.filter(payment=>payment.amountCents>0).map(payment=>payment.paidAt).sort().at(0):stage==='paid_in_full'?paid.filter(payment=>payment.amountCents>0).map(payment=>payment.paidAt).sort().at(-1):null);
 const audit={fromStage,stage,at:now,actorRole:'admin',originalAt};
 if(sr.status===STATUS.CANCELLED&&stage!=='cancelled'){sr.cancelledAt=null;sr.declinedBy='';sr.cancelledFromStatus='';sr.cancelledAtStage='';}
 let releaseReservation=false;
 if(stage==='cancelled'){
  if(sr.status!==STATUS.CANCELLED)throw failure('This booking is not closed.');
  sr.status=paid.length?STATUS.ACCEPTED:sr.acceptedAt?STATUS.ACCEPTED:sr.quotedAt?STATUS.QUOTED:STATUS.PENDING;
  sr.withdrawalHistory=[...(sr.withdrawalHistory||[]),{at:sr.cancelledAt,revivedAt:now,from:sr.cancelledFromStatus||''}];
  sr.cancelledAt=null;sr.declinedBy='';sr.cancelledFromStatus='';sr.cancelledAtStage='';
 }else if(stage==='expired'){
  if(!sr.quotedAt)throw failure('There is no quote to reactivate.');
  sr.status=STATUS.QUOTED;
  sr.expiresAt=new Date(+now+(Number(sr.validDays)||7)*86400000);
 }else if(stage==='negotiation'){
  if(sr.negotiation){sr.negotiation={...(sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation),withdrawn:true,resolvedAt:now};sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===sr.negotiation.revision?sr.negotiation:entry);}
  sr.negotiation=undefined;sr.negotiationRevision=(sr.negotiationRevision||0)+1;sr.changeRequestedAt=null;sr.changeRequest='';
  sr.status=journey.rule(sr.status).isBooked?sr.status:paid.length||sr.acceptedAt?STATUS.ACCEPTED:sr.quotedAt?STATUS.QUOTED:STATUS.PENDING;
 }else if(stage==='paid_in_full'){
  if(!paid.some(payment=>payment.amountCents>0))throw failure('There is no recorded payment to undo.');
  // Reverse the latest ledger entry, retaining its original amount and receipt.
  const latest=paid.filter(payment=>payment.amountCents>0).sort((a,b)=>new Date(a.paidAt||0)-new Date(b.paidAt||0)).at(-1);
  latest.voided=true;
  const remaining=livePayments(sr).reduce((sum,payment)=>sum+Number(payment.amountCents||0),0);
  const needed=Math.round(require('./quote-totals').quoteTotals(sr).deposit*100);
  if(remaining<needed){sr.status=STATUS.ACCEPTED;sr.confirmedAt=null;releaseReservation=true;}
 }else{
  if(clearsPayments(stage))for(const payment of paid)payment.voided=true;
  releaseReservation=true;sr.confirmedAt=null;
  sr.status=stage==='booked'||stage==='deposit_paid'||stage==='deposit_sent'?STATUS.ACCEPTED:stage==='quote_accepted'?STATUS.QUOTED:STATUS.PENDING;
  if(stage!=='booked')sr.depositSentAt=stage==='deposit_paid'?sr.depositSentAt:null;
  if(['available','meeting_completed','quote_ready','quote_accepted'].includes(stage)){
   archiveQuote(sr);sr.acceptedAt=null;sr.changeRequestedAt=null;sr.changeRequest='';
  }
  if(['available','meeting_completed','quote_ready'].includes(stage))clearQuote(sr);
  if(['available','meeting_completed'].includes(stage)){sr.meetingCompletedAt=null;sr.meetingCompletedBy='';}
  if(stage==='available'){
   const availability=require('./booking-availability'),previous=availability.availabilityFor(sr);
   if(previous.informedAt)sr.availabilityHistory=[...(sr.availabilityHistory||[]),{...previous,window:sr.availabilityWindow,changedAt:now}];
   sr.availabilityAcceptedAt=null;sr.availabilityUnavailableAt=null;sr.availabilityReason='';sr.availabilityWindow='';
  }
  if(stage==='quote_accepted'&&sr.quotedAt)sr.expiresAt=new Date(+now+(Number(sr.validDays)||7)*86400000);
 }
 sr.reminderSentAt=null;sr.quoteRevision=(sr.quoteRevision||0)+1;
 audit.toStage=journey.bookingStatusOf(sr);
 return {audit,releaseReservation};
}
module.exports={STAGES,undoBookingStage};
