const {quoteTotals,withRentalPrice}=require('./quote-totals-core.mjs');

// Every publication of a quote is kept (time and revision), so the first quote keeps its own date after a revised one is sent.
function recordQuotePublication(request,at=new Date()){
 request.quotedAt=at;
 request.offerDeclinedAt=null; // a new quote answers a decline
 request.quoteHistory=[...(request.quoteHistory||[]),{at,quoteRevision:request.quoteRevision||0}];
 return request;
}
module.exports={quoteTotals,withRentalPrice,recordQuotePublication};
