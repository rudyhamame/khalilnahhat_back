const {z}=require('zod');
const {ServiceRequest,ServicePrice}=require('./models');
const {Equipment}=require('./equipment');
const journey=require('./booking-journey');
const {equipmentDemand}=require('./equipment-demand');

const proposalSchema=z.object({
  quoteRevision:z.number().int().min(0),
  negotiationRevision:z.number().int().min(0),
  message:z.string().trim().max(2000).default(''),
  items:z.array(z.object({serviceId:z.string().trim().min(1).max(160),quantity:z.number().int().min(1).max(100000),unitPrice:z.number().finite().min(0).max(1000000).multipleOf(.01)})).min(1).max(200),
});
async function loadNegotiationCatalog(){
 const [services,equipment,prices]=await Promise.all([require('./setup-catalog').list(),Equipment.find({isActive:true}).lean(),ServicePrice.find({isActive:true}).lean()]);
 const priceMap=new Map(prices.map(row=>[row.serviceId,row]));
 const items=services.filter(row=>require('./service-offerings').isServiceOffering(row)).map(row=>({serviceId:`svc-${row.id}`,name:row.name,category:'service',minQuantity:1,unitPrice:priceMap.has(row.priceId)?Number(priceMap.get(row.priceId).amountCents)/100:null}));
if(!items.some(row=>row.serviceId==='svc-rental'))items.push({serviceId:'svc-rental',name:'Equipment rental',category:'service',minQuantity:1,unitPrice:priceMap.has('service-rental')?Number(priceMap.get('service-rental').amountCents)/100:null});
 items.push(...equipment.map(row=>({serviceId:row.slug,name:row.name,category:row.category,minQuantity:row.minQuantity||1,unitPrice:priceMap.has(row.slug)?Number(priceMap.get(row.slug).amountCents)/100:Number.isFinite(row.priceCents)?row.priceCents/100:null})));
 return {items,equipment};
}
function normalizeOffer(lines,catalog,currentItems=[]){
 const seen=new Set();
 const items=lines.map(line=>{
  if(seen.has(line.serviceId))throw new Error('Each service or equipment item can appear only once.');
  seen.add(line.serviceId);
  const active=catalog.items.find(row=>row.serviceId===line.serviceId);
  // Existing, retired lines can be kept or removed; retired additions are never accepted.
  const row=active||currentItems.find(item=>item.serviceId===line.serviceId);
  if(!row)throw new Error('An item is no longer available. Refresh the catalog.');
  if(row.category==='service'&&line.quantity!==1)throw new Error('Service quantity must be one.');
  if(line.quantity<(active?.minQuantity||1))throw new Error(`${row.name} requires a minimum quantity of ${active.minQuantity}.`);
  return {serviceId:line.serviceId,name:row.name,category:row.category,quantity:line.quantity,unitPrice:line.unitPrice};
 });
 equipmentDemand(items,catalog.equipment);
 // Equipment Rental is the sum of the offered equipment prices, whatever the client sent for it.
 const rental=items.find(item=>item.serviceId==='svc-rental');
 if(rental)rental.unitPrice=items.filter(item=>!item.serviceId.startsWith('svc-')).reduce((sum,item)=>sum+Math.round(Number(item.unitPrice||0)*100)*item.quantity,0)/100;
 return items;
}
function registerBookingNegotiation(app,{requireAuth,Model=ServiceRequest,serialize,loadCatalog=loadNegotiationCatalog}){
 app.get('/api/service-requests/negotiation-catalog',requireAuth,async(_req,res)=>res.set('Cache-Control','no-store').json({items:(await loadCatalog()).items}));
 // The administrator replies to the client's offer: the reply is saved on that offer and shows in the client's offer review.
 app.post('/api/service-requests/:id/negotiation/reply',requireAuth,async(req,res)=>{
  if(!require('./admin-role').isAdminUser(req.authUser))return res.status(403).json({message:'Admins only.'});
  const message=typeof req.body?.message==='string'?req.body.message.trim().slice(0,1000):'';
  if(!message)return res.status(400).json({message:'Write a reply first.'});
  const sr=await Model.findOne({externalId:req.params.id});
  if(!sr||!sr.negotiation)return res.status(404).json({message:'There is no client offer to reply to.'});
  const reply={message,at:new Date()};
  sr.negotiation={...(sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation),reply};
  sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===sr.negotiation.revision?{...(entry.toObject?entry.toObject():entry),reply}:entry);
  sr.markModified?.('negotiation');sr.markModified?.('negotiationHistory');
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload and try again.'});throw error;}
  return res.json({item:serialize(sr,true)});
 });
 // The administrator accepts the client's offer: the offered selection and prices become the published quote (a new quote revision), and the client is told.
 app.post('/api/service-requests/:id/negotiation/accept',requireAuth,async(req,res)=>{
  if(!require('./admin-role').isAdminUser(req.authUser))return res.status(403).json({message:'Admins only.'});
  const sr=await Model.findOne({externalId:req.params.id});
  if(!sr||!sr.negotiation||sr.negotiation.resolvedAt)return res.status(404).json({message:'There is no open client offer to accept.'});
  if(!journey.rule(sr.status).repriceable)return res.status(409).json({message:'This booking can no longer be repriced.'});
  const offer=sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation,at=new Date();
  sr.items=offer.items.map(item=>({serviceId:item.serviceId,name:item.name,category:item.category,quantity:item.quantity,unitPrice:item.unitPrice}));
  syncOrderSelection(sr);
  sr.items.forEach((item,index)=>{item.unitPrice=offer.items[index].unitPrice;});
  sr.status=journey.STATUS.QUOTED;sr.changeRequestedAt=null;sr.reminderSentAt=null;
  sr.quoteRevision=(sr.quoteRevision||0)+1;
  const accepted={...offer,resolvedAt:at,accepted:true};
  sr.negotiation=accepted;
  sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===accepted.revision?{...(entry.toObject?entry.toObject():entry),resolvedAt:at,accepted:true}:entry);
  require('./quote-totals').recordQuotePublication(sr,at);
  sr.expiresAt=new Date(at.getTime()+(sr.validDays||7)*86400000);
  sr.markModified?.('negotiation');sr.markModified?.('negotiationHistory');
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload and try again.'});throw error;}
  try{await require('./booking-events-mail').notifyBooking(sr,'booking-quote-updated');}catch(error){console.error('Failed to notify the client of the accepted offer:',error);}
  return res.json({item:serialize(sr,true)});
 });
 // The administrator modifies the client's offer: the prices typed in the Admin reply column replace the client's offered prices (items without a reply keep the client's price) and become the published quote, sent to the client as the answer to that revision.
 app.post('/api/service-requests/:id/negotiation/modify',requireAuth,async(req,res)=>{
  if(!require('./admin-role').isAdminUser(req.authUser))return res.status(403).json({message:'Admins only.'});
  const {z}=require('zod');
  const parsed=z.object({items:z.array(z.object({serviceId:z.string().trim().min(1),unitPrice:z.coerce.number().min(0).max(1000000)})).min(1)}).safeParse(req.body||{});
  if(!parsed.success)return res.status(400).json({message:'Enter a valid price for every item you change.'});
  const sr=await Model.findOne({externalId:req.params.id});
  if(!sr||!sr.negotiation||sr.negotiation.resolvedAt)return res.status(404).json({message:'There is no open client offer to modify.'});
  if(!journey.rule(sr.status).repriceable)return res.status(409).json({message:'This booking can no longer be repriced.'});
  const offer=sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation,reply=new Map(parsed.data.items.map(item=>[item.serviceId,item.unitPrice]));
  if(parsed.data.items.some(item=>item.serviceId==='svc-rental'||!offer.items.some(row=>row.serviceId===item.serviceId)))return res.status(400).json({message:'Reply only to the items of the offer. Equipment Rental is the sum of the equipment.'});
  if(!offer.items.some(row=>reply.has(row.serviceId)&&Math.round(reply.get(row.serviceId)*100)!==Math.round(Number(row.unitPrice||0)*100)))return res.status(400).json({message:'Change at least one price to modify the offer.'});
  const at=new Date();
  const items=offer.items.map(item=>({serviceId:item.serviceId,name:item.name,category:item.category,quantity:item.quantity,unitPrice:reply.has(item.serviceId)?reply.get(item.serviceId):item.unitPrice}));
  const rental=items.find(item=>item.serviceId==='svc-rental');
  if(rental)rental.unitPrice=items.filter(item=>!item.serviceId.startsWith('svc-')).reduce((sum,item)=>sum+Math.round(Number(item.unitPrice||0)*100)*item.quantity,0)/100;
  sr.items=items.map(item=>({...item}));
  syncOrderSelection(sr);
  sr.items.forEach((item,index)=>{item.unitPrice=items[index].unitPrice;});
  sr.status=journey.STATUS.QUOTED;sr.changeRequestedAt=null;sr.reminderSentAt=null;sr.offerDeclinedAt=null;
  sr.quoteRevision=(sr.quoteRevision||0)+1;
  const teamPrices=Object.fromEntries([...reply]),modified={...offer,resolvedAt:at,modified:true,teamPrices,teamRepliedAt:at};
  sr.negotiation=modified;
  sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===modified.revision?{...(entry.toObject?entry.toObject():entry),resolvedAt:at,modified:true,teamPrices,teamRepliedAt:at}:entry);
  require('./quote-totals').recordQuotePublication(sr,at);
  sr.expiresAt=new Date(at.getTime()+(sr.validDays||7)*86400000);
  sr.markModified?.('negotiation');sr.markModified?.('negotiationHistory');
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload and try again.'});throw error;}
  try{await require('./booking-events-mail').notifyBooking(sr,'booking-quote-updated');}catch(error){console.error('Failed to notify the client of the modified offer:',error);}
  return res.json({item:serialize(sr,true)});
 });
 // The client declines the offer on the table (the quote as it stands). The booking is NOT cancelled: it stays open, the decline is recorded, and the client can still negotiate or accept.
 app.post('/api/service-requests/:id/decline-offer',requireAuth,async(req,res)=>{
  const sr=await Model.findOne({externalId:req.params.id,userId:req.authUser._id});
  if(!sr)return res.status(404).json({message:'Booking not found.'});
  const rule=journey.rule(sr.status);
  if(!rule.showsPrices||!rule.awaitingClient)return res.status(409).json({message:'There is no offer waiting for your decision.'});
  if(sr.offerDeclinedAt)return res.json({item:serialize(sr,false)});
  sr.offerDeclinedAt=new Date();
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload and try again.'});throw error;}
  return res.json({item:serialize(sr,false)});
 });
 // The administrator's reply to each item of the client's offer: a price per item (a column of the offer table). The client's own offer is never changed.
 app.post('/api/service-requests/:id/negotiation/edit',requireAuth,async(req,res)=>{
  if(!require('./admin-role').isAdminUser(req.authUser))return res.status(403).json({message:'Admins only.'});
  const {z}=require('zod');
  const parsed=z.object({items:z.array(z.object({serviceId:z.string().trim().min(1),unitPrice:z.coerce.number().min(0).max(1000000)})).min(1)}).safeParse(req.body||{});
  if(!parsed.success)return res.status(400).json({message:'Enter a valid price for every item you reply to.'});
  const sr=await Model.findOne({externalId:req.params.id});
  if(!sr||!sr.negotiation||sr.negotiation.resolvedAt)return res.status(404).json({message:'There is no open client offer to reply to.'});
  const current=sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation,known=new Set(current.items.map(item=>item.serviceId));
  if(parsed.data.items.some(item=>!known.has(item.serviceId)||item.serviceId==='svc-rental'))return res.status(400).json({message:'Reply only to the items of the offer. Equipment Rental is the sum of the equipment.'});
  const teamPrices=Object.fromEntries(parsed.data.items.map(item=>[item.serviceId,item.unitPrice])),teamRepliedAt=new Date();
  sr.negotiation={...current,teamPrices,teamRepliedAt};
  sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===current.revision?{...(entry.toObject?entry.toObject():entry),teamPrices,teamRepliedAt}:entry);
  sr.markModified?.('negotiation');sr.markModified?.('negotiationHistory');
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload and try again.'});throw error;}
  return res.json({item:serialize(sr,true)});
 });
 // The administrator refuses the client's offer: the quote stays as it was published and the client can send a new offer or accept it.
 app.post('/api/service-requests/:id/negotiation/refuse',requireAuth,async(req,res)=>{
  if(!require('./admin-role').isAdminUser(req.authUser))return res.status(403).json({message:'Admins only.'});
  const message=typeof req.body?.message==='string'?req.body.message.trim().slice(0,1000):'';
  const sr=await Model.findOne({externalId:req.params.id});
  if(!sr||!sr.negotiation||sr.negotiation.resolvedAt)return res.status(404).json({message:'There is no open client offer to refuse.'});
  const at=new Date(),current=sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation;
  const refused={...current,resolvedAt:at,refused:true,...(message?{reply:{message,at}}:{})};
  sr.negotiation=refused;
  sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===refused.revision?{...(entry.toObject?entry.toObject():entry),resolvedAt:at,refused:true,...(message?{reply:{message,at}}:{})}:entry);
  if(sr.status===journey.STATUS.CHANGES_REQUESTED){sr.status=journey.STATUS.QUOTED;sr.changeRequestedAt=null;} // the published quote stands
  sr.markModified?.('negotiation');sr.markModified?.('negotiationHistory');
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload and try again.'});throw error;}
  return res.json({item:serialize(sr,true)});
 });
 app.post('/api/service-requests/:id/negotiation',requireAuth,async(req,res)=>{
  const parsed=proposalSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({message:'Enter valid quantities and offered prices for at least one service or equipment item.'});
  const sr=await Model.findOne({externalId:req.params.id,userId:req.authUser._id});
  if(!sr||String(sr.userId)!==String(req.authUser._id))return res.status(404).json({message:'Booking not found.'});
  if(!journey.rule(sr.status).canNegotiate)return res.status(409).json({message:'Changes close after the quote is accepted or the request is closed.'});
  if(journey.rule(sr.status).expires&&sr.expiresAt<=new Date())return res.status(409).json({message:'This quote expired. Ask the team to reactivate it.'});
  if(parsed.data.quoteRevision!==(sr.quoteRevision||0)||parsed.data.negotiationRevision!==(sr.negotiationRevision||0))return res.status(409).json({message:'The quote or offer changed. Refresh this booking before sending your offer.'});
  let items;
  try{items=normalizeOffer(parsed.data.items,await loadCatalog(),sr.items);}catch(error){return res.status(400).json({message:error.message});}
  sr.negotiationRevision=(sr.negotiationRevision||0)+1;
  const proposal={revision:sr.negotiationRevision,quoteRevision:sr.quoteRevision||0,quotedAt:sr.quotedAt||null,message:parsed.data.message,items,quotedItems:sr.items.map(item=>({serviceId:item.serviceId,name:item.name,category:item.category,quantity:item.quantity,unitPrice:item.unitPrice})),submittedAt:new Date(),resolvedAt:null};
  sr.negotiation=proposal;
  sr.negotiationHistory=[...(sr.negotiationHistory||[]),proposal];
  sr.changeRequest=proposal.message||'Client proposed item prices and selections.';
  if(sr.quotedAt){sr.status=journey.STATUS.CHANGES_REQUESTED;sr.changeRequestedAt=new Date();} // the pipeline shows "Offer sent" with this time
  try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Refresh before sending your offer.'});throw error;}
  return res.json({item:serialize(sr,false)});
 });
}
// An admin may adopt the proposed selection and adjust its prices before publishing a new quote.
function quoteSelection(sr,{proposalRevision}){
 if(proposalRevision===undefined)return sr.order?require('./service-offerings').reconcileServiceLines(sr.items,sr.order):sr.items;
 if(!sr.negotiation||sr.negotiation.resolvedAt||sr.negotiation.revision!==proposalRevision)throw new Error('This offer changed or has already been reviewed. Reload the booking.');
 return sr.negotiation.items;
}
function syncOrderSelection(sr){
 if(!sr.order)return;
 const order=structuredClone(sr.order);
 const selected=sr.items.filter(item=>item.serviceId.startsWith('svc-')).map(item=>item.serviceId.slice(4)).filter(id=>id!=='general');
 order.services=selected.filter(id=>['dj','mc','rental'].includes(id));
 order.music={...order.music,serviceChoices:structuredClone(order.music?.serviceChoices||{})};
 for(const id of new Set([...Object.keys(order.music.serviceChoices),...selected.filter(id=>!['dj','mc','rental'].includes(id))]))order.music.serviceChoices[id]={...order.music.serviceChoices[id],requested:selected.includes(id)};
 order.rental={...order.rental,requested:selected.includes('rental')};
 order.equipment=sr.items.filter(item=>!item.serviceId.startsWith('svc-')).map(item=>({id:item.serviceId,name:item.name,quantity:item.quantity}));
 order.music={...order.music,djRequested:order.services.includes('dj'),mcRequested:order.services.includes('mc')};
 sr.order=order;
 if(sr.event)sr.event={...sr.event,services:order.services};
}
module.exports={registerBookingNegotiation,loadNegotiationCatalog,normalizeOffer,proposalSchema,quoteSelection,syncOrderSelection};
