const {createBookingWorkflow}=require('./booking-workflow-core.mjs');
const workflow=createBookingWorkflow(require('../contracts/booking-journey.json'),{quoteTotals:require('./quote-totals').quoteTotals});
async function endCompletedAppointment(booking,{Meeting=require('./meetings').Meeting,forget=require('./meeting-room').forgetMeetingRoom}={}){
 const ended=await Meeting.findOneAndUpdate({bookingRequestId:booking.externalId,bookedBy:booking.userId,status:'booked'},{$set:{status:'ended',endedAt:booking.meetingCompletedAt||new Date()}},{new:true});
 if(ended)forget(String(ended._id||ended.id));
 return Boolean(ended);
}
module.exports={meetingCompleted:workflow.meetingCompleted,endCompletedAppointment};
