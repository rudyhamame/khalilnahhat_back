const plain=value=>value?.toObject?value.toObject():value;
const needsFreshQuote=request=>Boolean(request.modifiedAt&&(
 request.quotedAt&&new Date(request.quotedAt)<=new Date(request.modifiedAt)||
 request.negotiation&&(!request.negotiation.submittedAt||new Date(request.negotiation.submittedAt)<=new Date(request.modifiedAt))));

// Archive a published quote before changing its booking, then empty the working
// quote. The selected services/equipment and previous publications stay intact.
function archiveQuote(request){
 if(!request.quotedAt)return;
 const snapshot={at:request.quotedAt,acceptedAt:request.acceptedAt||null,depositSentAt:request.depositSentAt||null,quoteRevision:request.quoteRevision||0,
  items:structuredClone((request.items||[]).map(plain)),
  discountType:request.discountType,discountValue:request.discountValue,
  taxPercent:request.taxPercent,depositAmount:request.depositAmount,
  adminNote:request.adminNote,paymentInstructions:request.paymentInstructions,
  paymentOptions:request.paymentOptions,etransferEmail:request.etransferEmail,validDays:request.validDays};
 const history=(request.quoteHistory||[]).map(plain),index=history.findIndex(entry=>+new Date(entry.at)===+new Date(request.quotedAt));
 if(index<0)history.push(snapshot);else history[index]={...snapshot,...history[index]};
 request.quoteHistory=history;
}
function clearQuote(request){
 request.items=(request.items||[]).map(item=>({...plain(item),unitPrice:null}));
 Object.assign(request,{quotedAt:null,offerDeclinedAt:null,acceptedAt:null,depositSentAt:null,expiresAt:null,reminderSentAt:null,
  discountType:'amount',discountValue:0,depositAmount:0,adminNote:'',changeRequest:'',changeRequestedAt:null,
  paymentInstructions:'',paymentOptions:[],etransferEmail:'',validDays:7,taxPercent:13});
 if(request.negotiation){
  const closed={...plain(request.negotiation),resolvedAt:request.negotiation.resolvedAt||new Date(),withdrawn:true};
  const history=(request.negotiationHistory||[]).map(plain),index=history.findIndex(entry=>entry.revision===closed.revision);
  if(index<0)history.push(closed);else history[index]=closed;
  request.negotiationHistory=history;request.negotiation=undefined;
 }
}
module.exports={archiveQuote,clearQuote,needsFreshQuote};
