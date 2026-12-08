const {test}=require('node:test');const assert=require('node:assert/strict');
const {pricingServiceOfferings,serviceQuoteLines,reconcileServiceLines}=require('./service-offerings');
const {normalizeQuoteItems}=require('./quote-validation');
const {quoteSelection,syncOrderSelection,normalizeOffer}=require('./booking-negotiation');
const {calculateBookingPrice,quotePricingSelections,suggestUnitPrices}=require('./pricing-engine');
const core=require('./event-order');
const services=[{id:'dj',kind:'service',name:'DJ'},{id:'rental',kind:'service',name:'Rental'},{id:'event-coordination',kind:'service',serviceType:'offering',name:'Event Coordination'},{id:'brand-new-service',kind:'service',serviceType:'offering',name:'New service'},{id:'sound',kind:'service',name:'Sound Systems'}];
const order=()=>({...core.createEventOrder(),services:['dj'],music:{...core.createEventOrder().music,djRequested:true,serviceChoices:{'event-coordination':{requested:true,name:'Event Coordination'},'brand-new-service':{requested:true,name:'New service'}}}});
test('new catalogue offerings are priceable individually without treating equipment categories as services',()=>{
 const offerings=pricingServiceOfferings(services);
 assert.deepEqual(offerings.map(row=>row.id),['svc-dj','svc-rental','svc-event-coordination','svc-brand-new-service']);
 const selections=quotePricingSelections(serviceQuoteLines(order(),services));
 const policies=offerings.filter(row=>row.id!=='svc-rental').map((row,index)=>({id:'p'+index,offeringId:row.id,name:row.name,pricingMode:'fixed',status:'active',currency:'CAD',pricingUnits:[{type:'Service fee',amountCents:10000}]}));
 const result=calculateBookingPrice({selections},{offerings,policies,today:'2026-12-08'});
 assert.equal(suggestUnitPrices(result,selections).find(row=>row.serviceId==='svc-event-coordination').unitPrice,100);
});
test('catalogue validation accepts a real custom service, canonicalizes its name and rejects forged or retired services',()=>{
 const lines=serviceQuoteLines(order(),services);lines[1].name='Forged';
 assert.equal(normalizeQuoteItems(lines,[],services)[1].name,'Event Coordination');
 assert.throws(()=>normalizeQuoteItems([{serviceId:'svc-sound',quantity:1}],[],services),/Unknown service/);
 assert.throws(()=>normalizeQuoteItems([{serviceId:'svc-event-coordination',quantity:1}],[],services.map(row=>({...row,isActive:false}))),/Unknown service/);
});
test('old bookings recover missing requested service lines only in the working quote, with an unset price',()=>{
 const request={order:order(),items:[{serviceId:'svc-dj',name:'DJ',category:'service',quantity:1,unitPrice:500}]};
 const lines=quoteSelection(request,{});assert.equal(lines.length,3);assert.equal(lines[1].unitPrice,null);assert.equal(request.items.length,1);
 request.items=lines.map(row=>({...row,unitPrice:100}));syncOrderSelection(request);
 assert.equal(request.order.music.serviceChoices['event-coordination'].requested,true);assert.deepEqual(request.order.services,['dj']);
 request.items=request.items.filter(row=>row.serviceId!=='svc-event-coordination');syncOrderSelection(request);
 assert.equal(request.order.music.serviceChoices['event-coordination'].requested,false);assert.equal(request.order.music.serviceChoices['brand-new-service'].requested,true);
});
test('custom services survive repricing and can be negotiated like core services',()=>{
 const lines=serviceQuoteLines(order(),services).map(row=>({...row,unitPrice:100}));
 assert.equal(reconcileServiceLines(lines,order(),services)[1].unitPrice,100);
 const offer=normalizeOffer([{serviceId:'svc-event-coordination',quantity:1,unitPrice:75}],{items:lines,equipment:[]});
 assert.equal(offer[0].name,'Event Coordination');assert.equal(offer[0].unitPrice,75);
});
