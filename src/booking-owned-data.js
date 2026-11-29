// Remove only the draft/conversation explicitly captured by this booking.
async function removeBookingOwnedData(booking){
 const owner=String(booking.userId||''),id=booking.conversation?.draftId;
 if(id&&owner){
  await require('./deleted-event-drafts').retire(owner,id);
  await require('./booking-conversations').Conversation.deleteOne({_id:id,owner});
  await require('./event-drafts').EventDraft.deleteOne({_id:owner,draftId:id});
 }
 require('./meeting-room').forgetMeetingRoom(`booking:${booking.externalId}`);
}
module.exports={removeBookingOwnedData};
