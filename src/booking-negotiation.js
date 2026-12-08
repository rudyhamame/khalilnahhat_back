// Keep old clients from changing a booking through retired price-negotiation APIs.
function registerBookingNegotiation(app,{requireAuth}){
 const retired=(_req,res)=>res.status(410).json({code:'NEGOTIATION_REMOVED',message:'Price negotiation is no longer available. Discuss booking details with Echo before the quote, then review and accept or decline your quote.'});
 app.all(/^\/api\/service-requests\/(?:negotiation-catalog|[^/]+\/negotiation(?:\/[^/]+)?)\/?$/,requireAuth,retired);
}
module.exports={registerBookingNegotiation};
