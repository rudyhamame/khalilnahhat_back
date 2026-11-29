const cents=value=>Math.round((Number(value)||0)*100);
// Equipment Rental is priced as the sum of the booking's equipment (quantity x price). Its line shows that total and the equipment lines are not counted again.
function withRentalPrice(items=[],prices={}){
 if(!items.some(item=>item.serviceId==='svc-rental'))return prices;
 const sum=items.filter(item=>!String(item.serviceId).startsWith('svc-')).reduce((total,item)=>total+cents(prices?.[item.serviceId])*Number(item.quantity||0),0)/100;
 return {...prices,'svc-rental':sum};
}
const countedCents=items=>{
 const hasRental=items.some(item=>item.serviceId==='svc-rental');
 const equipment=items.filter(item=>!String(item.serviceId).startsWith('svc-')).reduce((sum,item)=>sum+cents(item.unitPrice)*Number(item.quantity||0),0);
 return items.reduce((sum,item)=>sum+(item.serviceId==='svc-rental'?equipment:hasRental&&!String(item.serviceId).startsWith('svc-')?0:cents(item.unitPrice)*Number(item.quantity||0)),0);
};
function quoteTotals(sr){
 const subtotalCents=Math.max(0,countedCents(sr.items||[]));
 const discountType=sr.discountType==='percent'?'percent':'amount';
 const discountValue=Math.max(0,Number(sr.discountValue)||0);
 const discountCents=Math.min(subtotalCents,discountType==='percent'?Math.round(subtotalCents*Math.min(100,discountValue)/100):cents(discountValue));
 const taxableCents=subtotalCents-discountCents;
 const taxPercent=Math.max(0,Number(sr.taxPercent)||0);
 const taxCents=Math.round(taxableCents*taxPercent/100),totalCents=taxableCents+taxCents;
 const depositCents=Math.min(Math.max(0,cents(sr.depositAmount)),totalCents);
 return {subtotal:subtotalCents/100,discountType,discountValue,discount:discountCents/100,taxableSubtotal:taxableCents/100,taxPercent,tax:taxCents/100,total:totalCents/100,deposit:depositCents/100,balance:(totalCents-depositCents)/100};
}

// Every publication of a quote is kept (time and revision), so the first quote keeps its own date after a revised one is sent.
function recordQuotePublication(request,at=new Date()){
 request.quotedAt=at;
 request.offerDeclinedAt=null; // a new quote answers a decline
 request.quoteHistory=[...(request.quoteHistory||[]),{at,quoteRevision:request.quoteRevision||0}];
 return request;
}
module.exports={quoteTotals,withRentalPrice,recordQuotePublication};
