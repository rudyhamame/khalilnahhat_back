// Shared, side-effect-free booking policy. Both API and UI use this exact file.
export function createBookingWorkflow(contract,{quoteTotals}){
 const STATUS=Object.freeze(Object.fromEntries(Object.keys(contract.statuses).map(key=>[key.toUpperCase(),key])));
 const empty={...Object.fromEntries(Object.keys(contract.facts).map(key=>[key,false])),label:'',labelAr:'',step:null,clientNext:'none',adminNext:'none'};
 const rows=Object.fromEntries(Object.entries(contract.statuses).map(([key,row])=>[key,Object.freeze({...empty,...Object.fromEntries(row.facts.map(fact=>[fact,true])),label:row.label,labelAr:row.labelAr,step:row.step,clientNext:row.clientNext,adminNext:row.adminNext})]));
 const rule=status=>rows[status]||empty;
 const payments=request=>(request.payments||[]).filter(payment=>!payment.voided);
 function meetingCompleted(request,availability=request.availability){
  const completed=new Date(request.meetingCompletedAt||0).getTime();
  const accepted=new Date(availability?.informedAt||request.availabilityAcceptedAt||0).getTime();
  const modified=new Date(request.modifiedAt||0).getTime();
  return completed>0&&completed>=accepted&&completed>=modified;
 }
 function stageOf(request,{availability=request.availability,serialized=true}={}){
  if(serialized&&(request.bookingStatus||request.journey?.clientStatus))return request.bookingStatus||request.journey.clientStatus;
  if(!rows[request.status]||request.status===STATUS.CANCELLED)return null;
  const facts=rule(request.status),ledger=payments(request),paid=ledger.some(payment=>Number(payment.amountCents)>0);
  const received=ledger.reduce((sum,payment)=>sum+Number(payment.amountCents||0),0),total=Math.round(quoteTotals(request).total*100);
  if(facts.isBooked)return total>0&&received>=total?'paid_in_full':'booked';
  if(paid)return 'deposit_paid';
  if(facts.canRecordDeposit)return request.depositSentAt?'deposit_sent':'quote_accepted';
  if(facts.showsPrices)return 'quote_ready';
  if(availability?.status==='unavailable')return 'unavailable';
  if(availability?.status==='available'||(!availability&&request.availabilityAcceptedAt))return meetingCompleted(request,availability)?'meeting_completed':'available';
  return 'requested';
 }
 function state(request={},options={}){
  const facts={...rule(request.status),...request.journey},stage=stageOf(request,options);
  const closed=request.status===STATUS.CANCELLED;
  const expired=request.status===STATUS.EXPIRED||Boolean(rule(request.status).expires&&facts.expires&&request.expiresAt&&new Date(request.expiresAt).getTime()<=(options.now??Date.now()));
  const hasPayments=payments(request).some(payment=>Number(payment.amountCents)>0);
  const depositLocked=Boolean(request.depositSentAt||hasPayments||facts.isBooked);
  return {...facts,stage,closed,expired,hasPayments,depositLocked,clientCancellable:Boolean(facts.cancellable&&!closed&&!expired&&!depositLocked),
   canScheduleMeeting:Boolean(facts.cancellable&&!closed&&!expired),
   meetingCompleted:meetingCompleted(request,options.availability),
   canPublishQuote:Boolean(facts.repriceable&&!closed&&(facts.showsPrices||meetingCompleted(request,options.availability))&&(['available','meeting_completed'].includes(stage)||facts.showsPrices)),
   needsAvailability:!closed&&!facts.showsPrices&&['requested','modified'].includes(stage),
   needsRevision:!closed&&facts.adminNext==='publish_revised_quote',
   canReportDeposit:!closed&&!expired&&facts.canRecordDeposit&&!hasPayments&&!request.depositSentAt&&(request.deposit??quoteTotals(request).deposit)>0,
  };
 }
 return {STATUS,rule,stageOf,state,meetingCompleted};
}
