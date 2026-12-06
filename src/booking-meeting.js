const {createBookingWorkflow}=require('./booking-workflow-core.mjs');
const workflow=createBookingWorkflow(require('../contracts/booking-journey.json'),{quoteTotals:require('./quote-totals').quoteTotals});
module.exports={meetingCompleted:workflow.meetingCompleted};
